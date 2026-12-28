import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { makeHandler, makeSetupHandler } from '../server/supreme-agent-api.mjs';

const credential = `sup_v1_${randomBytes(32).toString('hex')}`;
const id = randomUUID(), operationId = randomUUID();
const root = '/api/v1/lists';
const authorization = `Bearer ${credential}`;
async function request(dispatch, { method='GET', url=root, headers={}, body, chunks, setup=false }={}) {
  const result = { headers:{} };
  const parts = chunks ?? (body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]);
  const req = Object.assign(Readable.from(parts),{method,url,headers});
  Object.defineProperty(req,'body',{get(){assert.fail('Do not use the parsed body getter');}});
  await (setup?makeSetupHandler:makeHandler)(dispatch)(req,{
    setHeader:(key,value)=>{result.headers[key]=value;},
    set statusCode(value) {result.status=value;},
    end(value) {result.body=JSON.parse(value);},
  });
  return result;
}

test('HTTP rejects missing or malformed credentials without hitting the database', async () => {
  for(const header of [undefined,'Bearer abc','Basic abcd','Bearer '+credential+' extra']) {
    const r=await request(()=>assert.fail('auth should be rejected first'),{headers:{authorization:header}});
    assert.equal(r.status,401);assert.equal(r.headers['WWW-Authenticate'],'Bearer');assert.equal(r.headers['Cache-Control'],'no-store');
  }
});
test('HTTP parses the bounded typed request and passes a digest, never the presented token', async () => {
  const body={operationId,name:'Apples'};
  const r=await request((hash,route,value)=>{
    assert.equal(hash.toString('hex'), createHash('sha256').update(credential).digest('hex'));
    assert.deepEqual(route,{action:'add',id});assert.deepEqual(value,body);
    return {status:200,data:{applied:true,revision:3}};
  },{method:'POST',url:`${root}/${id}/items`,headers:{authorization,'content-type':'application/json'},body});
  assert.equal(r.status,200);assert.deepEqual(r.body,{applied:true,revision:3});
});
test('HTTP rejects oversized, unknown-path and malformed JSON requests', async () => {
  const unknown=()=>assert.fail('unapproved input must not reach the DB');
  const headers={authorization,'content-type':'application/json'};
  assert.equal((await request(unknown,{url:`${root}?token=no`,headers})).status,404);
  assert.equal((await request(unknown,{method:'DELETE',url:`${root}/${id}`,headers})).status,404);
  for(const body of ['{', '{}', {name:'x',operationId,extra:1},{name:'x'.repeat(4500),operationId}]) {
    assert.equal((await request(unknown,{method:'POST',url:`${root}/${id}/items`,headers,body})).status,400);
  }
});
test('HTTP exposes stable retry information and never forwards internal exceptions', async () => {
  const headers={authorization};
  const slow=await request(()=>({status:429,error:'rate_limited'}),{headers});
  assert.equal(slow.status,429);assert.equal(slow.headers['Retry-After'],'60');
  assert.equal(slow.body.error,'rate_limited');
  assert.match(slow.body.message,/keep using the list yourself/);
  const down=await request(()=>{throw Error('private database diagnosis');},{headers});
  assert.equal(down.status,503);assert.deepEqual(down.body,{error:'unavailable'});
});

test('the Vercel segment must exactly match the authoritative validated pathname', async () => {
  const headers={authorization};
  const path=`${root}/${id}`;
  const dispatch=(hash,route)=>{assert.deepEqual(route,{action:'read',id});return {status:200,data:{id}};};
  assert.equal((await request(dispatch,{url:`${path}?listId=${id}`,headers})).status,200);
  for(const url of [`${path}?listId=${randomUUID()}`,`${path}?listId=${id}&extra=1`,`${path}?listId=${id}&listId=${id}`,`${root}?listId=${id}`])
    assert.equal((await request(()=>assert.fail(),{url,headers})).status,404);
});

test('body byte limit applies before JSON parsing for streamed requests', async () => {
  const payload=JSON.stringify({name:'Apples',operationId});
  const url=`${root}/${id}/items`;
  const headers={authorization,'content-type':'application/json'};
  const dispatch=()=>({status:200,data:{applied:true}});
  const deny=()=>assert.fail('Invalid request must not reach the database');
  assert.equal((await request(dispatch,{method:'POST',url,headers,chunks:[Buffer.from(payload.slice(0,11)),Buffer.from(payload.slice(11)),Buffer.alloc(4096-Buffer.byteLength(payload),32)]})).status,200);
  const tooLarge=await request(deny,{method:'POST',url,headers,chunks:[Buffer.from(payload),Buffer.alloc(4097-Buffer.byteLength(payload),32)]});
  assert.equal(tooLarge.status,400);assert.deepEqual(tooLarge.body,{error:'invalid_request'});
  assert.equal((await request(deny,{method:'POST',url,headers,chunks:[Buffer.from([0xc0,0xaf])]})).status,400);
  assert.equal((await request(deny,{method:'POST',url,headers:{...headers,'content-length':'1'},body:payload})).status,400);
});

test('ordered item batch accepts a single operation or 16, with an exact shape per kind',async()=>{
  const url=`${root}/${id}/operations?listId=${id}`;
  const headers={authorization,'content-type':'application/json'};
  const make=()=>({kind:'add',name:'Seven apples',operationId:randomUUID()});
  const one=make();
  const edit={kind:'edit',name:one.name,operationId:randomUUID(),generation:one.operationId,note:'No bag',quantity:2.125,unit:'kg'};
  const move={kind:'move',name:one.name,operationId:randomUUID(),generation:one.operationId,before:null,beforeGeneration:null};
  for (const operations of [[one],[one,edit,move],Array.from({length:16},make)]) {
    const result=await request((hash,route,value)=>{
      assert.deepEqual(route,{action:'operations',id}); assert.deepEqual(value,{operations});
      return {status:200,data:{revision:31,results:operations.map(op=>({operationId:op.operationId,applied:true}))}};
    },{method:'POST',url,headers,body:{operations}});
    assert.equal(result.status,200); assert.equal(result.body.results.length,operations.length);
  }
  for (const operations of [[],Array.from({length:17},make),[one,one],[{...one,actor:id}],[{...one,kind:'delete'}],
    [{...edit,quantity:1.0001}],[{...edit,unit:'each'}],[{...edit,newName:' A'}],[{...move,before:'Salt'}],[{...one,generation:null}],
    [{...move,kind:'undo'}],[{...move,kind:'move',before:null,beforeGeneration:id}]]) {
    const result=await request(()=>assert.fail('invalid operations must be rejected before the broker'),{method:'POST',url,headers,body:{operations}});
    assert.equal(result.status,400);
  }
});

test('a note travels with a new item and an edit may name only what changes',async()=>{
  const url=`${root}/${id}/operations?listId=${id}`;
  const headers={authorization,'content-type':'application/json'};
  const add={kind:'add',name:'Cottage cheese',operationId:randomUUID(),note:'5% fat, 500 g'};
  const noteOnly={kind:'edit',name:add.name,operationId:randomUUID(),generation:add.operationId,note:'5% fat, 500 g, blue lid'};
  const quantityOnly={kind:'edit',name:add.name,operationId:randomUUID(),generation:noteOnly.operationId,quantity:2,unit:'each'};
  const renameOnly={kind:'edit',name:add.name,operationId:randomUUID(),generation:quantityOnly.operationId,newName:'Cottage cheese 5%'};
  const full={kind:'edit',name:add.name,operationId:randomUUID(),generation:renameOnly.operationId,quantity:0.5,unit:'kg',note:'Family size'};
  const emptyNote={kind:'edit',name:add.name,operationId:randomUUID(),generation:full.operationId,note:''};
  const operations=[add,noteOnly,quantityOnly,renameOnly,full,emptyNote];
  const result=await request((hash,route,value)=>{
    assert.deepEqual(route,{action:'operations',id}); assert.deepEqual(value,{operations});
    return {status:200,data:{revision:44,results:operations.map(op=>({operationId:op.operationId,applied:true}))}};
  },{method:'POST',url,headers,body:{operations}});
  assert.equal(result.status,200); assert.equal(result.body.results.length,operations.length);
  for (const operations of [[{...add,note:'x'.repeat(161)}],[{...add,note:'bad\u0007'}],
    [{...noteOnly,quantity:2}],[{...noteOnly,unit:'each'}],[{...noteOnly,note:'x'.repeat(161)}],
    [{kind:'edit',name:add.name,operationId:randomUUID(),generation:add.operationId}]]) {
    const rejected=await request(()=>assert.fail('invalid note shapes must be rejected before the broker'),{method:'POST',url,headers,body:{operations}});
    assert.equal(rejected.status,400);
  }
});

test('setup exchange only uses a typed POST and passes only the digest to the broker',async()=>{
  const code=`sup_setup_${randomBytes(32).toString('hex')}`;
  const url='/api/v1/agent-setup', headers={'content-type':'application/json'};
  const denied=()=>assert.fail('Setup methods that were not explicitly authorized should never call the broker');
  for(const method of ['HEAD','GET','OPTIONS']) {
    const seen=await request(denied,{setup:true,method,url,headers,body:{code}});
    assert.equal(seen.status,405);assert.equal(seen.headers.Allow,'POST');assert.equal(seen.headers['Cache-Control'],'no-store');
  }
  assert.equal((await request(denied,{setup:true,method:'POST',url:`${url}?code=${code}`,headers,body:{code}})).status,404);
  for(const body of [{code:'bad'},{code,actor:id},{code:[code]},{code:credential}]) {
    assert.equal((await request(denied,{setup:true,method:'POST',url,headers,body})).status,400);
  }
  const req={setup:true,method:'POST',url,headers,body:{code}};
  const good=await request((hash,route,input)=>{
    assert.equal(hash.toString('hex'),createHash('sha256').update(code).digest('hex'));
    assert.deepEqual(route,{action:'setup'});assert.deepEqual(input,{});
    return {status:200,data:{accessToken:credential,tokenType:'Bearer',listId:id,ignored:'never returned'}};
  },req);
  assert.equal(good.status,200);assert.deepEqual(good.body,{accessToken:credential,tokenType:'Bearer',listId:id});
  assert.equal(good.headers['Cache-Control'],'no-store');assert.equal(good.headers['Referrer-Policy'],'no-referrer');
  assert.equal((await request(()=>({status:401,error:'invalid_setup'}),req)).status,401);
  assert.deepEqual((await request(()=>{throw Error('internal diagnosis');},req)).body,{error:'unavailable'});
});

test('import verifies typed requests and only relaxes the body bound for the import route',async()=>{
  const headers={authorization,'content-type':'application/json'}, url=`${root}/${id}/import`;
  const batchId=randomUUID(), items=Array.from({length:80},(_,i)=>({name:`Fixture ${i} ${'x'.repeat(62)}`,status:'bought'}));
  const body={batchId,dryRun:true,items}; assert.ok(JSON.stringify(body).length>4096);
  const accepted=await request((hash,route,input)=>{
    assert.deepEqual(route,{id,action:'import'});assert.deepEqual(input,body);
    assert.deepEqual(hash,createHash('sha256').update(credential).digest());return {status:200,data:{wouldInsert:80}};
  },{method:'POST',url:url+`?listId=${id}`,headers,body});
  assert.equal(accepted.status,200); assert.equal(accepted.headers['Cache-Control'],'no-store');
  for(const invalid of [{...body,dryRun:'true'},{...body,batchId:'fake'},{...body,items:[...items,items[0]]},{...body,items:[{name:'a',status:'buy'}]},{...body,items:[{name:'a',status:'bought',gen:id}]},{...body,other:id}]){
    const r=await request(()=>assert.fail('Invalid import should not reach DB'),{method:'POST',url,headers,body:invalid}); assert.equal(r.status,400);
  }
  const big={...body,items:items.map(()=>({name:'🐱'.repeat(75),status:'both'}))};
  assert.equal((await request(()=>assert.fail('Oversize'),{method:'POST',url,headers,body:big})).status,400);
  assert.equal((await request(()=>assert.fail('Wrong method'),{method:'GET',url,headers})).status,404);
  assert.deepEqual((await request(()=>({status:409,error:'batch_conflict'}),{method:'POST',url,headers,body})).body,{error:'batch_conflict'});
  assert.equal((await request(()=>({status:429,error:'rate_limited'}),{method:'POST',url,headers,body})).headers['Retry-After'],'60');
});

test('HTTP supports Editor export and typed Editor/Reader invitations, never owner or list management', async()=>{
  const headers={authorization,'content-type':'application/json'};
  const path=`${root}/${id}`;
  const good=await request((_,route,input)=>{
    assert.deepEqual(route,{action:'export',id}); assert.deepEqual(input,{}); return {status:200,data:{name:'Synthetic',list:{id,revision:0,items:[]}}};
  },{url:`${path}/export?listId=${id}`,headers});
  assert.equal(good.status,200); assert.equal(good.headers['Cache-Control'],'no-store'); assert.equal(good.body.list.id,id);
  const denied=await request(()=>({status:403,error:'permission_denied'}),{url:`${path}/export`,headers});
  assert.equal(denied.status,403);
  const invite={email:'user@example.invalid',role:'reader'};
  const goodInvite=await request((_,route,input)=>{
    assert.deepEqual(route,{action:'invite',id}); assert.deepEqual(input,invite); return {status:200,data:{invitationCode:operationId}};
  },{method:'POST',url:`${path}/invitations`,headers,body:invite});
  assert.equal(goodInvite.status,200);
  for (const role of ['owner',null,true]) assert.equal((await request(()=>assert.fail('Invalid role'),{method:'POST',url:`${path}/invitations`,headers,body:{...invite,role}})).status,400);
  for (const method of ['DELETE','PATCH','PUT']) assert.equal((await request(()=>assert.fail('List management is not exposed'),{method,url:path,headers})).status,404);
});

test('the same setup POST exchanges a shared invitation UUID without accepting a supplied identity, list, or role', async()=>{
  const req={setup:true,method:'POST',url:'/api/v1/agent-setup',headers:{'content-type':'application/json'},body:{code:id}};
  const good=await request((code,route,value)=>{
    assert.equal(code,id);assert.deepEqual(route,{action:'shareSetup'});assert.deepEqual(value,{});
    return {status:200,data:{accessToken:credential,tokenType:'Bearer',listId:operationId,role:'reader'}};
  },req);
  assert.equal(good.status,200);assert.deepEqual(good.body,{accessToken:credential,tokenType:'Bearer',listId:operationId,role:'reader'});
  assert.equal(good.headers['Cache-Control'],'no-store');
  assert.equal(good.headers['Referrer-Policy'],'no-referrer');
  assert.deepEqual((await request(()=>({status:409,error:'connection_limit'}),req)).body,{error:'connection_limit'});
  assert.equal((await request(()=>({status:401,error:'invalid_setup'}),req)).status,401);
  assert.equal((await request(()=>({status:200,data:{accessToken:credential,tokenType:'Bearer',listId:id,role:'owner'}}),req)).status,503);
  for(const extraneous of [{role:'editor'},{listId:id},{email:'test@example.invalid'}]) {
    assert.equal((await request(()=>assert.fail('Unexpected client-supplied fields'),{...req,body:{...req.body,...extraneous}})).status,400);
  }
});
