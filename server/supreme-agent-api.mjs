import { createHash } from 'node:crypto';
import pg from 'pg';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const token = /^Bearer (sup_v1_[0-9a-f]{64})$/;
const limit = 4096;
const errors = new Set(['invalid_token','rate_limited','permission_denied','list_unavailable','invalid_request','item_limit','unknown_endpoint']);
let pool;

function parseRoute(method, path) {
  if (path === '/api/v1/lists' && method === 'GET') return {action:'lists'};
  const match = /^\/api\/v1\/lists\/([0-9a-f-]+)(?:\/(items|items\/bought|invitations))?$/i.exec(path);
  if (!match || !uuid.test(match[1])) return null;
  const [, id, tail] = match;
  if (method === 'GET' && !tail) return {action:'read',id};
  if (method !== 'POST') return null;
  const action = {items:'add','items/bought':'buy',invitations:'invite'}[tail];
  return action ? {action,id} : null;
}

async function body(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) return null;
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length)>limit)) return null;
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
      if (total>limit) return null;
      chunks.push(chunk);
    }
    if (length !== undefined && total !== Number(length)) return null;
    return decode(Buffer.concat(chunks,total));
  }
  return null;
}
function validate(action,value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (action==='invite') return keys.length===1 && typeof value.email==='string' && value.email.length<=254 && email.test(value.email) && !/\p{Cc}/u.test(value.email);
  return keys.every(k=>['name','operationId','generation'].includes(k)) &&
    typeof value.name==='string' && value.name===value.name.trim() && value.name===value.name.normalize('NFC') &&
    !/\p{Cc}/u.test(value.name) && [...value.name].length>=1 && [...value.name].length<=80 &&
    typeof value.operationId==='string' && uuid.test(value.operationId) &&
    (value.generation===undefined && action==='add' || typeof value.generation==='string' && uuid.test(value.generation));
}

async function run(hash,route,value) {
  if (!process.env.SUPREME_API_DB_URL || !process.env.SUPREME_API_DB_CA) throw Error('API unavailable');
  // Do not append sslmode parameters to the connection URL; the pinned CA below owns TLS.
  pool ??= new pg.Pool({connectionString:process.env.SUPREME_API_DB_URL,
    ssl:{rejectUnauthorized:true,ca:process.env.SUPREME_API_DB_CA},max:1,idleTimeoutMillis:5000,connectionTimeoutMillis:2500,query_timeout:6500});
  pool.listenerCount('error') || pool.on('error',()=>{});
  const c=await pool.connect(); let ok=false;
  try {
    await c.query('begin');
    await c.query("set local statement_timeout='4s'");
    const r=await c.query('select supreme_gateway.request($1,$2,$3,$4,$5,$6,$7) as result',
      [hash,route.action,route.id??null,value.operationId??null,value.name??null,value.generation??null,value.email??null]);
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
      try { value=await body(req); if(!validate(route.action,value))return fail(400,'invalid_request'); }
      catch { return fail(400,'invalid_request'); }
    }
    try {
      const result=await dispatch(createHash('sha256').update(match[1]).digest(),route,value);
      if (result?.status===200) return send(200,result.data);
      if (!errors.has(result?.error) || ![400,401,403,404,409,429].includes(result?.status)) return fail(503,'unavailable');
      if (result.status===429)res.setHeader('Retry-After','60');
      if (result.status===401)res.setHeader('WWW-Authenticate','Bearer');
      return fail(result.status,result.error);
    } catch { return fail(503,'unavailable'); }
  };
}
export default makeHandler();
