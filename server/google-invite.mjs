import { createHash } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { gatewayPool, hasGatewayConfig } from './supreme-gateway.mjs';

const verifier = new OAuth2Client();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const maxBytes = 10000;
const recentSeconds = 300;

async function parse(req) {
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw Error('length');
  const chunks = []; let count = 0;
  const stream = typeof req.iterator === 'function' ? req.iterator({ destroyOnReturn:false }) : req;
  for await (const data of stream) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    count += chunk.length;
    if (count > maxBytes) throw Error('length');
    chunks.push(chunk);
  }
  if (length !== undefined && count !== Number(length)) throw Error('length');
  return JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(Buffer.concat(chunks,count)));
}

async function decode(credential, audience) {
  return (await verifier.verifyIdToken({idToken:credential,audience})).getPayload();
}

async function prepare(kind, code, email) {
  const client = await gatewayPool().connect();
  let committed = false;
  try {
    await client.query('begin');
    await client.query("set local statement_timeout='4s'");
    const result = await client.query('select supreme_gateway.prepare_google_invite($1,$2,$3) as outcome', [kind, code, email]);
    await client.query('commit');
    committed = true;
    return result.rows[0]?.outcome;
  } finally {
    if (!committed) try { await client.query('rollback'); } catch { /* Connection is discarded. */ }
    client.release(committed ? undefined : true);
  }
}

export function googleInviteHandler({config=()=>({
  audience:process.env.VITE_SUPREME_GOOGLE_INVITE_CLIENT_ID,
  origin:process.env.SUPREME_GOOGLE_INVITE_ORIGIN,
  bindingAvailable:hasGatewayConfig(),
}),decodeIdentity=decode,prepareInvite=prepare, clock=()=>Math.floor(Date.now()/1000)}={}) {
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options','nosniff');
    const finish=(code,error,joined=false)=>{res.statusCode=code;res.end(JSON.stringify(error?{error}:{ok:true,newAccount:joined}));};
    const c=config();
    if (!c.audience || !c.origin || !c.bindingAvailable) return finish(503,'unavailable');
    if (req.method !== 'POST' || req.url?.includes('?')) return finish(404,'unknown_endpoint');
    if (req.headers.origin !== c.origin) return finish(403,'not_allowed');
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) return finish(400,'invalid_request');
    let value;
    try { value=await parse(req); } catch { return finish(400,'invalid_request'); }
    if (!value || Array.isArray(value) || typeof value!=='object' || Object.keys(value).length!==4 ||
        !['app','list'].includes(value.kind) || typeof value.code!=='string' || !uuid.test(value.code) ||
        typeof value.credential!=='string' || value.credential.length>8500 || !jwt.test(value.credential) ||
        typeof value.nonce!=='string' || !/^[0-9a-f]{64}$/.test(value.nonce)) return finish(400,'invalid_request');
    let identity;
    try { identity=await decodeIdentity(value.credential,c.audience); } catch { return finish(401,'google_sign_in_invalid'); }
    const age=clock()-identity?.iat;
    const nonce=createHash('sha256').update(value.nonce).digest('hex');
    if (identity?.email_verified!==true || typeof identity.email!=='string' || identity.email.length>254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity.email) || /\p{Cc}/u.test(identity.email) ||
        typeof identity.sub!=='string' || !identity.sub || identity.nonce!==nonce || !Number.isFinite(age) || age < -30 || age>recentSeconds) {
      return finish(401,'google_sign_in_invalid');
    }
    try {
      // The verified identity belongs to this signer. Never accept a caller-supplied address.
      const outcome=await prepareInvite(value.kind,value.code,identity.email.trim().toLowerCase());
      if (outcome==='new'||outcome==='existing') return finish(200,undefined,outcome==='new');
      if (outcome==='full') return finish(409,'signup_full');
      if (outcome==='unavailable') return finish(403,'invite_unavailable');
      return finish(503,'unavailable');
    } catch { return finish(503,'unavailable'); }
  };
}

export default googleInviteHandler();
