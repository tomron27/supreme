import { createHash } from 'node:crypto';
import { gatewayPool } from './supreme-gateway.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const setupPattern=/^sup_setup_[0-9a-f]{64}$/;
const token = /^Bearer (sup_v1_[0-9a-f]{64})$/;
const limit = 4096;
const errors = new Set(['invalid_token','rate_limited','permission_denied','list_unavailable','invalid_request','item_limit','unknown_endpoint','batch_conflict','import_receipt_limit']);

function parseRoute(method, path) {
  if (path === '/api/v1/lists' && method === 'GET') return {action:'lists'};
  const match = /^\/api\/v1\/lists\/([0-9a-f-]+)(?:\/(items|items\/bought|invitations|operations|import|export))?$/i.exec(path);
  if (!match || !uuid.test(match[1])) return null;
  const [, id, tail] = match;
  if (method === 'GET' && !tail) return {action:'read',id};
  if (method === 'GET' && tail === 'export') return {action:'export',id};
  if (method !== 'POST') return null;
  const action = {items:'add','items/bought':'buy',invitations:'invite',operations:'operations',import:'import'}[tail];
  return action ? {action,id} : null;
}

async function body(req, maxBytes=limit) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) return null;
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length)>maxBytes)) return null;
  // Read native request bytes first. Vercel's request.body getter parses the
  // entire payload and would lose the raw byte count before validation.
  const decode = bytes => JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
  if (typeof req[Symbol.asyncIterator] === 'function') {
    const chunks=[]; let total=0;
    // Let the platform send a JSON error rather than destroying the response
    // socket when the handler stops reading an oversized request.
    const stream = typeof req.iterator === 'function' ? req.iterator({destroyOnReturn:false}) : req;
    for await (const part of stream) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
      total+=chunk.length;
      if (total>maxBytes) return null;
      chunks.push(chunk);
    }
    if (length !== undefined && total !== Number(length)) return null;
    return decode(Buffer.concat(chunks,total));
  }
  return null;
}
const text=(value,max,min=0)=>typeof value==='string' && [...value].length>=min && [...value].length<=max && !/\p{Cc}/u.test(value);
const name=value=>text(value,80,1) && value===value.trim() && value===value.normalize('NFC');
const id=value=>typeof value==='string' && uuid.test(value);
const kinds=new Set(['add','buy','edit','edit_history','move','remove','undo','delete_history']);
function validateOperations(value) {
  if (Object.keys(value).length!==1 || !Array.isArray(value.operations) || value.operations.length<1 || value.operations.length>16) return false;
  const unique=new Set();
  return value.operations.every(op=>{
    if (!op || typeof op!=='object' || Array.isArray(op) || !kinds.has(op.kind) || !name(op.name) || !id(op.operationId)
      || ((op.kind!=='add' || Object.hasOwn(op,'generation')) && !id(op.generation))) return false;
    const same=op.operationId.toLowerCase(); if (unique.has(same)) return false; unique.add(same);
    const keys=['kind','name','operationId','generation'];
    if (op.kind==='edit' || op.kind==='edit_history') {
      keys.push('quantity','unit','note','newName');
      const {quantity:q,unit,note,newName}=op;
      const hasQuantity=Object.hasOwn(op,'quantity'), hasUnit=Object.hasOwn(op,'unit');
      // quantity and unit travel together, note and newName stand alone, and an
      // edit must name at least one field to change.
      if (hasQuantity!==hasUnit || (!hasQuantity && !Object.hasOwn(op,'note') && !Object.hasOwn(op,'newName'))) return false;
      if (Object.hasOwn(op,'note') && !text(note,160)) return false;
      if (Object.hasOwn(op,'newName') && !name(newName)) return false;
      if (hasQuantity && (typeof q!=='number' || !Number.isFinite(q) || q>999
        || (unit==='each' ? q<1 || !Number.isInteger(q) : unit!=='kg' || q<.001 || Number(q.toFixed(3))!==q))) return false;
    } else if (op.kind==='add') {
      keys.push('note');
      if (Object.hasOwn(op,'note') && !text(op.note,160)) return false;
    } else if (op.kind==='move') {
      keys.push('before','beforeGeneration');
      if (!(op.before===undefined && op.beforeGeneration===undefined || op.before===null && op.beforeGeneration===null
        || name(op.before) && id(op.beforeGeneration))) return false;
    }
    return Object.keys(op).every(key=>keys.includes(key));
  });
}
function validate(action,value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (action==='operations') return validateOperations(value);
  if (action==='import') return keys.length===3 && id(value.batchId) && typeof value.dryRun==='boolean' && Array.isArray(value.items)
    && value.items.length>=1 && value.items.length<=80 && value.items.every(item=>item && typeof item==='object' && !Array.isArray(item)
      && Object.keys(item).length===2 && name(item.name) && ['to_buy','bought','both'].includes(item.status));
  if (action==='invite') return keys.every(key=>key==='email'||key==='role') && (!Object.hasOwn(value,'role') || ['editor','reader'].includes(value.role)) && typeof value.email==='string' && value.email.length<=254 && email.test(value.email) && !/\p{Cc}/u.test(value.email);
  return keys.every(k=>['name','operationId','generation'].includes(k)) &&
    typeof value.name==='string' && value.name===value.name.trim() && value.name===value.name.normalize('NFC') &&
    !/\p{Cc}/u.test(value.name) && [...value.name].length>=1 && [...value.name].length<=80 &&
    typeof value.operationId==='string' && uuid.test(value.operationId) &&
    (value.generation===undefined && action==='add' || typeof value.generation==='string' && uuid.test(value.generation));
}

export async function run(verifier,route,value) {
  const c=await gatewayPool().connect(); let ok=false;
  try {
    await c.query('begin');
    await c.query("set local statement_timeout='4s'");
    const r=route.action==='setup' ? await c.query('select supreme_gateway.redeem_agent_setup($1) as result',[verifier])
      : route.action==='shareSetup' ? await c.query('select supreme_gateway.redeem_share_link($1) as result',[verifier]) : route.action==='operations' ? await c.query('select supreme_gateway.request_items($1,$2,$3::jsonb) as result',
      [verifier,route.id,JSON.stringify(value.operations)]) : route.action==='import' ? await c.query('select supreme_gateway.import_items($1,$2,$3,$4,$5::jsonb) as result',
      [verifier,route.id,value.batchId,value.dryRun,JSON.stringify(value.items)]) : await c.query('select supreme_gateway.request($1,$2,$3,$4,$5,$6,$7) as result',
      [verifier,route.action,route.id??null,value.operationId??null,(route.action==='invite'?value.role:value.name)??null,value.generation??null,value.email??null]);
    await c.query('commit'); ok=true; return r.rows[0]?.result;
  } finally { if(!ok)try{await c.query('rollback');}catch{} c.release(ok?undefined:true); }
}

export function makeHandler(dispatch=run) {
  return async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options','nosniff');
    const send=(status,data)=>{res.statusCode=status;res.end(JSON.stringify(data));};
    const fail=(status,error)=>send(status,{error});
    const match=typeof req.headers.authorization==='string' && token.exec(req.headers.authorization);
    if (!match) { res.setHeader('WWW-Authenticate','Bearer'); return fail(401,'invalid_token'); }
    const rawUrl = req.url || '';
    const q = rawUrl.indexOf('?');
    const route = parseRoute(req.method, q === -1 ? rawUrl : rawUrl.slice(0,q));
    // Vercel appends the single dynamic segment as a routing parameter.
    // Use the validated pathname for routing and reject any other query input.
    const query = q < 0 ? [] : [...new URLSearchParams(rawUrl.slice(q+1))];
    const platformSegment = route?.id && query.length === 1 && query[0][0] === 'listId' && query[0][1] === route.id;
    if (!route || (q >= 0 && !platformSegment)) return fail(404,'unknown_endpoint');
    let value={};
    if (req.method==='POST') {
      try { value=await body(req,route.action==='import'?16384:limit); if(!validate(route.action,value))return fail(400,'invalid_request'); }
      catch { return fail(400,'invalid_request'); }
    }
    try {
      const result=await dispatch(createHash('sha256').update(match[1]).digest(),route,value);
      if (result?.status===200) return send(200,result.data);
      if (!errors.has(result?.error) || ![400,401,403,404,409,429].includes(result?.status)) return fail(503,'unavailable');
      if (result.status===429){
        res.setHeader('Retry-After','60');
        return send(429,{error:result.error,message:'A quick pause: the assistant made several requests in a short time. You can keep using the list yourself, or the assistant can try again later.'});
      }
      if (result.status===401)res.setHeader('WWW-Authenticate','Bearer');
      return fail(result.status,result.error);
    } catch { return fail(503,'unavailable'); }
  };
}
export function makeSetupHandler(dispatch=run) {
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    const send=(status,data)=>{res.statusCode=status;res.end(JSON.stringify(data));};
    if (req.method!=='POST') {res.setHeader('Allow','POST');return send(405,{error:'method_not_allowed'});}
    if (req.url!=='/api/v1/agent-setup') return send(404,{error:'unknown_endpoint'});
    let value;
    try{value=await body(req);}catch{return send(400,{error:'invalid_request'});}
    if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1
      || typeof value.code!=='string' || (!setupPattern.test(value.code) && !uuid.test(value.code))) return send(400,{error:'invalid_request'});
    try {
      const shared=uuid.test(value.code);
      const result=shared ? await dispatch(value.code,{action:'shareSetup'},{})
        : await dispatch(createHash('sha256').update(value.code).digest(),{action:'setup'},{});
      if (result?.status===401 && result.error==='invalid_setup') return send(401,{error:'invalid_setup'});
      if (shared && result?.status===409 && result.error==='connection_limit') return send(409,{error:'connection_limit'});
      if (result?.status===200 && typeof result.data?.accessToken==='string' && /^sup_v1_[0-9a-f]{64}$/.test(result.data.accessToken)
        && result.data.tokenType==='Bearer' && id(result.data.listId) && (!shared || ['editor','reader'].includes(result.data.role))) return send(200,{accessToken:result.data.accessToken,tokenType:'Bearer',listId:result.data.listId,...(['editor','reader'].includes(result.data.role)?{role:result.data.role}:{})});
    } catch { /* No secret or service error enters logs or a response. */ }
    return send(503,{error:'unavailable'});
  };
}
export default makeHandler();
