import { createHash } from 'node:crypto';
import { gatewayPool } from './supreme-gateway.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxBytes = 8192;

function originOf(req) {
  const proto = typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'].split(',')[0].trim() : 'https';
  const host = typeof req.headers.host === 'string' ? req.headers.host : '';
  return host ? `${proto}://${host}` : '';
}

async function readBody(req, limit = maxBytes) {
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limit)) return null;
  const chunks = []; let total = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    total += chunk.length;
    if (total > limit) return null;
    chunks.push(chunk);
  }
  if (length !== undefined && total !== Number(length)) return null;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total));
  const type = (req.headers['content-type'] || '').toLowerCase();
  if (type.startsWith('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
  return JSON.parse(text);
}

async function query(sql, params) {
  const client = await gatewayPool().connect();
  let ok = false;
  try {
    await client.query('begin');
    await client.query("set local statement_timeout='4s'");
    const result = await client.query(sql, params);
    await client.query('commit');
    ok = true;
    return result.rows[0]?.result;
  } finally {
    if (!ok) try { await client.query('rollback'); } catch { /* The connection is discarded. */ }
    client.release(ok ? undefined : true);
  }
}

// A caller is identified by a hash of its address, never by the address itself,
// and the budget lives in the database so every instance counts together.
function callerOf(req) {
  const forwarded = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'].split(',')[0].trim() : '';
  const address = forwarded || (typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '') || 'unknown';
  return createHash('sha256').update(address).digest();
}

async function withinBudget(req, limit, scope = 'default') {
  try { return (await query('select supreme_gateway.oauth_rate_hit($1,$2,$3) as result', [callerOf(req), scope, limit])) === true; }
  catch { return false; } // Fail closed: a budget that cannot be counted is not a budget.
}

function tooMany(res, send) {
  res.setHeader('Retry-After', '60');
  return send(429, { error: 'slow_down', error_description: 'Too many attempts from this address. Wait a minute and try again.' });
}

export function makeMetadataHandler({ kind: fixedKind, origin = originOf } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.statusCode = 405; return res.end(JSON.stringify({ error: 'method_not_allowed' })); }
    const base = origin(req);
    if (!base) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_request' })); }
    const kind = fixedKind ?? new URL(req.url || '/', base).searchParams.get('kind');
    const body = kind === 'protected-resource' ? {
      resource: `${base}/api/mcp`,
      authorization_servers: [base],
      scopes_supported: ['list'],
      bearer_methods_supported: ['header'],
      resource_documentation: `${base}/mcp.md`,
    } : {
      issuer: base,
      authorization_endpoint: `${base}/api/oauth/authorize`,
      token_endpoint: `${base}/api/oauth/token`,
      registration_endpoint: `${base}/api/oauth/register`,
      scopes_supported: ['list'],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      service_documentation: `${base}/mcp.md`,
    };
    res.statusCode = 200;
    res.end(JSON.stringify(body));
  };
}

export function makeRegisterHandler({ dispatch = (name, uris) => query('select supreme_gateway.mcp_register_client($1,$2::jsonb) as result', [name, JSON.stringify(uris)]), allow = withinBudget, limit = 10, scope = 'register' } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, data) => { res.statusCode = status; res.end(JSON.stringify(data)); };
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(405, { error: 'method_not_allowed' }); }
    if (!(await allow(req, limit, scope))) return tooMany(res, send);
    let value;
    try { value = await readBody(req); } catch { return send(400, { error: 'invalid_client_metadata' }); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return send(400, { error: 'invalid_client_metadata' });
    const name = typeof value.client_name === 'string' ? value.client_name : '';
    const uris = value.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every(uri => typeof uri === 'string')) {
      return send(400, { error: 'invalid_redirect_uri' });
    }
    try {
      const result = await dispatch(name, uris);
      if (result?.status === 200) { const { status, ...client } = result; return send(201, client); }
      if (result?.status === 400) return send(400, { error: result.error });
      if (result?.status === 429) { res.setHeader('Retry-After', '60'); return send(429, { error: 'rate_limited' }); }
    } catch { /* No internal detail leaves the server. */ }
    return send(503, { error: 'unavailable' });
  };
}

export function makeTokenHandler({ allow = withinBudget, limit = 30, scope = 'token', dispatch = (body) => body.grant_type === 'refresh_token'
  ? query('select supreme_gateway.mcp_refresh($1,$2) as result', [body.refresh_token, body.client_id])
  : query('select supreme_gateway.mcp_exchange($1,$2,$3,$4) as result', [body.code, body.code_verifier, body.client_id, body.redirect_uri]) } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, data) => { res.statusCode = status; res.end(JSON.stringify(data)); };
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(405, { error: 'invalid_request' }); }
    if (!(await allow(req, limit, scope))) return tooMany(res, send);
    let body;
    try { body = await readBody(req); } catch { return send(400, { error: 'invalid_request' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { error: 'invalid_request' });
    const grant = body.grant_type;
    if (grant !== 'authorization_code' && grant !== 'refresh_token') return send(400, { error: 'unsupported_grant_type' });
    if (typeof body.client_id !== 'string' || !uuid.test(body.client_id)) return send(400, { error: 'invalid_client' });
    if (grant === 'authorization_code') {
      if (typeof body.code !== 'string' || !/^[0-9a-f]{64}$/.test(body.code)) return send(400, { error: 'invalid_grant' });
      if (typeof body.code_verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(body.code_verifier)) return send(400, { error: 'invalid_grant' });
      if (typeof body.redirect_uri !== 'string' || body.redirect_uri.length > 512) return send(400, { error: 'invalid_grant' });
    } else if (typeof body.refresh_token !== 'string' || !/^[0-9a-f]{64}$/.test(body.refresh_token)) {
      return send(400, { error: 'invalid_grant' });
    }
    try {
      const result = await dispatch({ ...body, grant_type: grant });
      if (result?.status === 200) return send(200, result.data);
      if (result?.status === 400) return send(400, { error: 'invalid_grant' });
      if (result?.status === 409) return send(409, { error: 'connection_limit', error_description: 'The owner already has the maximum number of connected agents.' });
      if (result?.status === 403) return send(403, { error: 'access_denied' });
    } catch { /* No internal detail leaves the server. */ }
    return send(503, { error: 'temporarily_unavailable' });
  };
}

export function makeConfigHandler({ env = process.env } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.statusCode = 405; return res.end('{}'); }
    const url = (env.VITE_SUPABASE_URL || '').trim();
    const key = (env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
    res.statusCode = url && key ? 200 : 503;
    res.end(JSON.stringify(url && key ? { url, key } : { error: 'unavailable' }));
  };
}

// Tells the consent page which app is asking. It refuses to describe a client
// for a redirect URI that client never registered, so a crafted link cannot
// borrow a familiar name.
export function makeClientInfoHandler({ dispatch = (client, redirect) => query('select supreme_gateway.mcp_client_info($1,$2) as result', [client, redirect]), allow = withinBudget, limit = 60, scope = 'client' } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, data) => { res.statusCode = status; res.end(JSON.stringify(data)); };
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(405, { error: 'method_not_allowed' }); }
    if (!(await allow(req, limit, scope))) return tooMany(res, send);
    const params = new URL(req.url || '/', 'https://placeholder.invalid').searchParams;
    const client = params.get('client_id') || '';
    const redirect = params.get('redirect_uri') || '';
    if (!uuid.test(client) || !redirect || redirect.length > 512) return send(400, { error: 'invalid_request' });
    try {
      const info = await dispatch(client, redirect);
      if (!info) return send(404, { error: 'invalid_client' });
      return send(200, info);
    } catch { return send(503, { error: 'unavailable' }); }
  };
}
