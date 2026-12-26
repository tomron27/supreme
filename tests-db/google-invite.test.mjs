import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { googleInviteHandler } from '../server/google-invite.mjs';
const now=1800000200, nonce='f'.repeat(64), reference='00000000-0000-4000-8000-000000000001';
const origin='https://example.invalid', config=()=>({origin,audience:'Google audience',bindingAvailable:true});
const valid={kind:'list',credential:'header.payload.signature',code:reference,nonce};
const identity={email_verified:true, email:'SAMPLE@example.invalid',sub:'google-subject',iat:now,nonce:createHash('sha256').update(nonce).digest('hex')};
async function send(handler,payload=valid,opts={}) {
  const text=typeof payload==='string'?payload:JSON.stringify(payload);
  const body=Readable.from([Buffer.from(text)]);body.method=opts.method||'POST';body.url=opts.path||'/api/v1/internal/google-invite';
  body.headers={'content-type':'application/json',origin,'content-length':String(Buffer.byteLength(text)),...opts.headers};
  const headers={};const res={setHeader(a,b){headers[a]=b},end(b){this.data=JSON.parse(b)}};
  await handler(body,res);assert.equal(headers['Cache-Control'],'no-store');return [res.statusCode,res.data];
}
test('Google invite binds only the email from a recent Google-verified ID token with matching nonce', async()=>{
  const calls=[];
  const handler=googleInviteHandler({config,clock:()=>now,decodeIdentity:async(token,audience)=>{
    assert.equal(token,valid.credential);assert.equal(audience,'Google audience');return identity;
  },prepareInvite:async(kind,code,email)=>{calls.push([kind,code,email]);return kind==='app'?'new':'existing';}});
  assert.deepEqual(await send(handler),[200,{ok:true,newAccount:false}]);
  assert.deepEqual(calls,[['list',reference,'sample@example.invalid']]);
  assert.deepEqual(await send(handler,{...valid,kind:'app'}),[200,{ok:true,newAccount:true}]);
  assert.equal(calls[1][0],'app');
});
test('Google invite rejects other origins, bad content, unverified emails, stale tokens and bad nonce',async()=>{
  let touched=false;
  const create=decodeIdentity=>googleInviteHandler({config,clock:()=>now,decodeIdentity,prepareInvite:async()=>{touched=true;}});
  const validHandler=create(async()=>identity);
  assert.equal((await send(validHandler,valid,{headers:{origin:'https://elsewhere.invalid'}}))[0],403);
  assert.equal((await send(validHandler,{...valid,email:'other@example.invalid'}))[0],400);
  assert.equal((await send(validHandler,' '.repeat(10001)))[0],400);
  assert.equal((await send(validHandler,valid,{path:'/?q=foo'}))[0],404);
  assert.equal((await send(create(async()=>({...identity,email_verified:false}))))[0],401);
  assert.equal((await send(create(async()=>({...identity,iat:now-301}))))[0],401);
  assert.equal((await send(create(async()=>({...identity,nonce:'mismatch'}))))[0],401);
  assert.equal((await send(create(async()=>{throw Error('Wrong issuer or audience');})))[0],401);
  assert.equal(touched,false);
});

test('Google invite status only follows server results for a verified signer',async()=>{
  const create=outcome=>googleInviteHandler({config,clock:()=>now,decodeIdentity:async()=>identity,prepareInvite:async()=>outcome});
  assert.deepEqual(await send(create('full')),[409,{error:'signup_full'}]);
  assert.deepEqual(await send(create('unavailable')),[403,{error:'invite_unavailable'}]);
  assert.deepEqual(await send(create(null)),[503,{error:'unavailable'}]);
});
