import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { makeMetadataHandler, makeRegisterHandler, makeTokenHandler } from '../server/supreme-oauth.mjs';
import { makeMcpHandler } from '../server/supreme-mcp.mjs';

const clientId = randomUUID();
const redirect = 'http://127.0.0.1:8976/callback';
const verifier = randomBytes(32).toString('base64url');

async function call(handler, { method = 'GET', url = '/', headers = {}, body } = {}) {
  const result = { headers: {} };
  const parts = body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)];
  const req = Object.assign(Readable.from(parts), { method, url, headers });
  await handler(req, {
    setHeader: (key, value) => { result.headers[key.toLowerCase()] = value; },
    set statusCode(value) { result.status = value; },
    end(value) { result.body = value === undefined ? undefined : JSON.parse(value); },
  });
  return result;
}
const never = () => assert.fail('invalid input must not reach the database');
const allowAll = async () => true;

test('discovery documents the authorization server and the protected resource', async () => {
  const server = await call(makeMetadataHandler({ kind: 'authorization-server', origin: () => 'https://lists.example' }), { url: '/.well-known/oauth-authorization-server' });
  assert.equal(server.status, 200);
  assert.equal(server.headers['cache-control'], 'no-store');
  assert.equal(server.body.issuer, 'https://lists.example');
  assert.equal(server.body.authorization_endpoint, 'https://lists.example/api/oauth/authorize');
  assert.equal(server.body.token_endpoint, 'https://lists.example/api/oauth/token');
  assert.equal(server.body.registration_endpoint, 'https://lists.example/api/oauth/register');
  assert.deepEqual(server.body.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(server.body.token_endpoint_auth_methods_supported, ['none']);
  const resource = await call(makeMetadataHandler({ kind: 'protected-resource', origin: () => 'https://lists.example' }));
  assert.equal(resource.body.resource, 'https://lists.example/api/mcp');
  assert.deepEqual(resource.body.authorization_servers, ['https://lists.example']);
  const denied = await call(makeMetadataHandler({ kind: 'authorization-server', origin: () => 'https://lists.example' }), { method: 'POST' });
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.allow, 'GET');
});

test('registration validates client metadata before it reaches the database', async () => {
  for (const body of ['{', '[]', { redirect_uris: 'https://a.example/cb' }, { redirect_uris: [] }, { redirect_uris: [1] }, { redirect_uris: Array.from({ length: 6 }, (_, index) => `https://a${index}.example/cb`) }]) {
    assert.equal((await call(makeRegisterHandler({ allow: allowAll, dispatch: never }), { method: 'POST', body })).status, 400, JSON.stringify(body));
  }
  const accepted = await call(makeRegisterHandler({ allow: allowAll,
    dispatch: async (name, uris) => { assert.equal(name, 'Claude'); assert.deepEqual(uris, [redirect]); return { status: 200, client_id: clientId, client_name: name, redirect_uris: uris }; },
  }), { method: 'POST', body: { client_name: 'Claude', redirect_uris: [redirect] } });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.client_id, clientId);
  assert.equal(accepted.body.status, undefined);
  assert.equal((await call(makeRegisterHandler({ allow: allowAll, dispatch: async () => ({ status: 429, error: 'rate_limited' }) }), { method: 'POST', body: { client_name: 'x', redirect_uris: [redirect] } })).status, 429);
  const limited = await call(makeRegisterHandler({ allow: allowAll, dispatch: async () => ({ status: 429, error: 'rate_limited' }) }), { method: 'POST', body: { client_name: 'x', redirect_uris: [redirect] } });
  assert.equal(limited.headers['retry-after'], '60');
  const down = await call(makeRegisterHandler({ allow: allowAll, dispatch: async () => { throw Error('private database diagnosis'); } }), { method: 'POST', body: { client_name: 'x', redirect_uris: [redirect] } });
  assert.equal(down.status, 503);
  assert.deepEqual(down.body, { error: 'unavailable' });
});

test('the token endpoint takes form posts, refuses malformed grants, and never leaks internals', async () => {
  const form = (value) => ({ method: 'POST', body: new URLSearchParams(value).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const handler = makeTokenHandler({ allow: allowAll, dispatch: never });
  assert.equal((await call(handler, form({ grant_type: 'client_credentials', client_id: clientId }))).status, 400);
  assert.equal((await call(handler, form({ grant_type: 'authorization_code', client_id: 'nope' }))).status, 400);
  assert.equal((await call(handler, form({ grant_type: 'authorization_code', client_id: clientId, code: 'short', code_verifier: verifier, redirect_uri: redirect }))).status, 400);
  assert.equal((await call(handler, form({ grant_type: 'authorization_code', client_id: clientId, code: 'a'.repeat(64), code_verifier: 'short', redirect_uri: redirect }))).status, 400);
  assert.equal((await call(handler, form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'nope' }))).status, 400);

  const grant = await call(makeTokenHandler({ allow: allowAll,
    dispatch: async body => {
      assert.equal(body.grant_type, 'authorization_code');
      assert.equal(body.client_id, clientId);
      assert.equal(body.code, 'a'.repeat(64));
      assert.equal(body.code_verifier, verifier);
      return { status: 200, data: { access_token: 'sup_v1_' + 'b'.repeat(64), token_type: 'Bearer', refresh_token: 'c'.repeat(64), list_id: randomUUID(), role: 'editor' } };
    },
  }), form({ grant_type: 'authorization_code', client_id: clientId, code: 'a'.repeat(64), code_verifier: verifier, redirect_uri: redirect }));
  assert.equal(grant.status, 200);
  assert.equal(grant.headers['cache-control'], 'no-store');
  assert.equal(grant.body.token_type, 'Bearer');
  assert.equal((await call(makeTokenHandler({ allow: allowAll, dispatch: async () => ({ status: 409, error: 'connection_limit' }) }), form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'd'.repeat(64) }))).status, 409);
  assert.equal((await call(makeTokenHandler({ allow: allowAll, dispatch: async () => ({ status: 400, error: 'invalid_grant' }) }), form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'd'.repeat(64) }))).status, 400);
  assert.equal((await call(makeTokenHandler({ allow: allowAll, dispatch: async () => ({ status: 403 }) }), form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'd'.repeat(64) }))).status, 403);
  const down = await call(makeTokenHandler({ allow: allowAll, dispatch: async () => { throw Error('private database diagnosis'); } }), form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'd'.repeat(64) }));
  assert.equal(down.status, 503);
  assert.deepEqual(down.body, { error: 'temporarily_unavailable' });
  const oversized = await call(makeTokenHandler({ allow: allowAll, dispatch: never }), { method: 'POST', body: 'x'.repeat(9000) });
  assert.equal(oversized.status, 400);
});

test('the MCP endpoint points a client at OAuth when no key is presented', async () => {
  const denied = await call(makeMcpHandler({ dispatch: never, origin: () => 'https://lists.example' }), { method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers['www-authenticate'], 'Bearer realm="supreme", resource_metadata="https://lists.example/.well-known/oauth-protected-resource"');
  const plain = await call(makeMcpHandler({ dispatch: never, origin: () => '' }), { method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(plain.headers['www-authenticate'], 'Bearer realm="supreme"');
  const derived = await call(makeMcpHandler({ dispatch: never }), { method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json', host: 'lists.example', 'x-forwarded-proto': 'https' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(derived.headers['www-authenticate'], 'Bearer realm="supreme", resource_metadata="https://lists.example/.well-known/oauth-protected-resource"');
});

test('both token and registration endpoints answer 429 once the caller is over budget', async () => {
  const spent = async () => false;
  const token = await call(makeTokenHandler({ allow: spent, dispatch: never }), {
    method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'd'.repeat(64) }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(token.status, 429);
  assert.equal(token.headers['retry-after'], '60');
  assert.equal(token.body.error, 'slow_down');
  const register = await call(makeRegisterHandler({ allow: spent, dispatch: never }), { method: 'POST', body: { client_name: 'x', redirect_uris: [redirect] } });
  assert.equal(register.status, 429);
  assert.equal(register.headers['retry-after'], '60');
});
