import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { makeMcpHandler } from '../server/supreme-mcp.mjs';

const credential = `sup_v1_${randomBytes(32).toString('hex')}`;
const authorization = `Bearer ${credential}`;
const listId = randomUUID();

async function call(dispatch, { method = 'POST', body, headers = {}, raw } = {}) {
  const result = { headers: {} };
  const payload = raw ?? (body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]);
  const req = Object.assign(Readable.from(payload), {
    method,
    url: '/api/mcp',
    headers: { 'content-type': 'application/json', ...headers },
  });
  await makeMcpHandler({ dispatch })(req, {
    setHeader: (key, value) => { result.headers[key.toLowerCase()] = value; },
    set statusCode(value) { result.status = value; },
    end(value) { result.body = value === undefined ? undefined : JSON.parse(value); },
  });
  return result;
}

const snapshot = {
  id: listId,
  revision: 12,
  items: [
    { name: 'Cottage cheese', active: true, generation: randomUUID(), quantity: 1, unit: 'each', note: '5% fat, 500 g', rank: 1, lastBought: null, purchases: [] },
    { name: 'Milk', active: false, generation: randomUUID(), quantity: 2, unit: 'each', note: '', rank: 2, lastBought: 9, purchases: [{ quantity: 2, note: '', unit: 'each' }] },
  ],
};

function gateway({ read = snapshot, operations = { results: [{ applied: true }], revision: 13 }, imported = { inserted: 1 }, onCall } = {}) {
  return async (hash, route, value) => {
    onCall?.(route, value);
    assert.equal(hash.toString('hex'), createHash('sha256').update(credential).digest('hex'));
    if (route.action === 'lists') return { status: 200, data: { lists: [{ id: listId, name: 'list', role: 'editor' }] } };
    if (route.action === 'read') return { status: 200, data: read };
    if (route.action === 'operations') return { status: 200, data: operations };
    if (route.action === 'import') return { status: 200, data: imported };
    throw Error('unexpected ' + route.action);
  };
}

test('MCP requires a bearer key and refuses methods that would open a stream', async () => {
  const deny = () => assert.fail('an unauthenticated request must not reach the database');
  const missing = await call(deny, { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(missing.status, 401);
  assert.match(missing.headers['www-authenticate'], /^Bearer/);
  assert.equal(missing.headers['cache-control'], 'no-store');
  const get = await call(deny, { method: 'GET', headers: { authorization } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.allow, 'POST');
});

test('MCP initializes with tools only, and acknowledges the initialized notification', async () => {
  const dispatch = gateway();
  const init = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } } });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.deepEqual(Object.keys(init.body.result.capabilities), ['tools']);
  assert.equal(init.body.result.serverInfo.name, 'supreme');
  assert.match(init.body.result.instructions, /Read the list before changing it/);
  const ready = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  assert.equal(ready.status, 202);
  assert.equal(ready.body, undefined);
});

test('MCP lists a small tool surface and marks the read tool as read-only', async () => {
  const listed = await call(gateway(), { headers: { authorization }, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } });
  const names = listed.body.result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['read_shopping_list', 'add_item', 'edit_item', 'mark_bought', 'remove_item', 'import_items']);
  for (const tool of listed.body.result.tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.match(tool.description, /Use this when/);
  }
  assert.equal(listed.body.result.tools[0].annotations.readOnlyHint, true);
  assert.ok(listed.body.result.tools.slice(1).every(tool => tool.annotations.readOnlyHint === false));
  assert.equal(listed.body.result.tools.find(tool => tool.name === 'remove_item').annotations.destructiveHint, true);
});

test('MCP never accepts a list identifier from the model', async () => {
  const seen = [];
  const result = await call(gateway({ onCall: route => seen.push(route) }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_shopping_list', arguments: { listId: randomUUID() } } },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(seen.map(route => route.action), ['lists', 'read']);
  assert.deepEqual(seen[1], { action: 'read', id: listId });
  const payload = JSON.parse(result.body.result.content[0].text);
  assert.deepEqual(payload.toBuy, [{ name: 'Cottage cheese', quantity: 1, unit: 'each', note: '5% fat, 500 g', category: null }]);
  assert.equal(payload.bought[0].name, 'Milk');
  assert.equal(payload.revision, 12);
});

test('add_item writes the note and the amount in the same tool call', async () => {
  const operations = [];
  const read = { ...snapshot, items: [{ name: 'Tomatoes', active: true, generation: randomUUID(), quantity: 1, unit: 'each', note: '', rank: 1, lastBought: null, purchases: [] }] };
  const result = await call(gateway({ read, onCall: (route, value) => { if (route.action === 'operations') operations.push(...value.operations); } }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'add_item', arguments: { name: 'Cucumbers', note: 'Cherry, 250 g', quantity: 2, unit: 'each' } } },
  });
  assert.equal(result.status, 200);
  assert.equal(operations.length, 2);
  assert.deepEqual(operations[0], { kind: 'add', name: 'Cucumbers', operationId: operations[0].operationId, note: 'Cherry, 250 g' });
  assert.equal(operations[1].kind, 'edit');
  assert.equal(operations[1].quantity, 2);
  assert.equal(operations[1].unit, 'each');
  assert.equal(operations[1].note, 'Cherry, 250 g');
  assert.equal(JSON.parse(result.body.result.content[0].text).applied, true);
});

test('add_item starts fruit and vegetables at one kilo unless the caller says otherwise', async () => {
  const seen = [];
  const dispatch = gateway({ onCall: (route, value) => { if (route.action === 'operations') seen.push(value.operations); } });
  const call2 = (id, args) => call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'add_item', arguments: args } } });
  await call2(20, { name: 'עגבניות' });
  assert.equal(seen[0][0].kind, 'add');
  assert.deepEqual({ quantity: seen[0][1].quantity, unit: seen[0][1].unit }, { quantity: 1, unit: 'kg' });
  await call2(21, { name: 'עגבניות שרי', quantity: 2, unit: 'each' });
  assert.deepEqual({ quantity: seen[1][1].quantity, unit: seen[1][1].unit }, { quantity: 2, unit: 'each' });
  await call2(22, { name: 'נייר טואלט' });
  assert.equal(seen[2].length, 1, 'a packaged item still arrives without a measure');
});

test('edit_item sends only what changed and keeps the stored unit', async () => {
  const operations = [];
  const result = await call(gateway({ onCall: (route, value) => { if (route.action === 'operations') operations.push(...value.operations); } }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'edit_item', arguments: { name: 'Cottage cheese', note: 'Blue lid' } } },
  });
  assert.equal(result.status, 200);
  assert.equal(operations.length, 1);
  assert.deepEqual(operations[0], { kind: 'edit', name: 'Cottage cheese', generation: snapshot.items[0].generation, operationId: operations[0].operationId, note: 'Blue lid' });
  assert.equal(operations[0].quantity, undefined);
  const amount = await call(gateway({ onCall: (route, value) => { if (route.action === 'operations') operations.push(...value.operations); } }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'edit_item', arguments: { name: 'Cottage cheese', quantity: 3 } } },
  });
  assert.equal(amount.status, 200);
  assert.equal(operations[1].quantity, 3);
  assert.equal(operations[1].unit, 'each');
});

test('mark_bought needs a live item, and a missing one is an answer rather than an error', async () => {
  const operations = [];
  const ok = await call(gateway({ onCall: (route, value) => { if (route.action === 'operations') operations.push(...value.operations); } }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'mark_bought', arguments: { name: 'Cottage cheese' } } },
  });
  assert.equal(ok.status, 200);
  assert.equal(operations[0].kind, 'buy');
  assert.equal(operations[0].generation, snapshot.items[0].generation);
  const missing = await call(gateway(), { headers: { authorization }, body: { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'mark_bought', arguments: { name: 'Not on the list' } } } });
  assert.equal(missing.body.result.isError, undefined);
  assert.equal(JSON.parse(missing.body.result.content[0].text).applied, false);
});

test('import_items previews and commits through the same endpoint', async () => {
  const seen = [];
  const result = await call(gateway({ onCall: (route, value) => { if (route.action === 'import') seen.push(value); } }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'import_items', arguments: { items: [{ name: 'Apples', status: 'to_buy' }], dry_run: true } } },
  });
  assert.equal(result.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].dryRun, true);
  assert.equal(seen[0].items[0].name, 'Apples');
  assert.match(seen[0].batchId, /^[0-9a-f-]{36}$/);
});

test('MCP maps refusals to tool errors the model can act on', async () => {
  const denied = await call(async (hash, route) => (route.action === 'lists' ? { status: 200, data: { lists: [{ id: listId }] } } : { status: 403, error: 'permission_denied' }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'mark_bought', arguments: { name: 'Cottage cheese' } } },
  });
  assert.equal(denied.status, 200);
  assert.equal(denied.body.result.isError, true);
  assert.match(denied.body.result.content[0].text, /does not allow that action/);
  const limited = await call(async () => ({ status: 429, error: 'rate_limited' }), {
    headers: { authorization },
    body: { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'read_shopping_list', arguments: {} } },
  });
  assert.equal(limited.body.result.isError, true);
  assert.match(limited.body.result.content[0].text, /key is not usable/);
});

test('MCP rejects malformed envelopes, unknown tools and unknown methods', async () => {
  const dispatch = gateway();
  assert.equal((await call(dispatch, { headers: { authorization }, raw: ['{'] })).status, 400);
  assert.equal((await call(dispatch, { headers: { authorization }, body: { id: 1, method: 'tools/list' } })).status, 400);
  const unknownTool = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'delete_list', arguments: {} } } });
  assert.equal(unknownTool.body.error.code, -32602);
  const unknownMethod = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 13, method: 'resources/list' } });
  assert.equal(unknownMethod.body.error.code, -32601);
  const notification = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', method: 'resources/list' } });
  assert.equal(notification.status, 202);
});

test('A disconnected key answers 401 so the client signs in again', async () => {
  const revoked = async (hash, route) => {
    if (route.action === 'lists') return { status: 401, error: 'invalid_token' };
    assert.fail('nothing else should be called for a dead key');
  };
  const init = await call(revoked, { headers: { authorization, host: 'supreme.example' }, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } });
  assert.equal(init.status, 401);
  assert.match(init.headers['www-authenticate'], /resource_metadata/);
  const tool = await call(revoked, { headers: { authorization }, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_shopping_list', arguments: {} } } });
  assert.equal(tool.status, 401);
});

test('dry_run must be a boolean, so a preview never writes by accident', async () => {
  let imported = 0;
  const dispatch = gateway({ onCall: (route) => { if (route.action === 'import') imported += 1; } });
  const body = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'import_items', arguments: { items: [{ name: 'Milk', status: 'to_buy' }], dry_run: 'true' } } };
  const result = await call(dispatch, { headers: { authorization }, body });
  assert.equal(imported, 0);
  assert.equal(result.status, 200);
  const text = JSON.parse(result.body.result.content[0].text);
  assert.equal(text.applied, false);
  assert.match(text.reason, /true or false/);
});

test('remove_item removes an active item and refuses one that is not there', async () => {
  const seen = [];
  const dispatch = gateway({ onCall: (route, value) => { if (route.action === 'operations') seen.push(value.operations); } });
  const gone = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'remove_item', arguments: { name: 'Cottage cheese' } } } });
  assert.equal(JSON.parse(gone.body.result.content[0].text).applied, true);
  assert.equal(seen[0][0].kind, 'remove');
  assert.equal(seen[0][0].name, 'Cottage cheese');
  assert.equal(seen[0][0].generation, snapshot.items[0].generation);
  const missing = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'remove_item', arguments: { name: 'Nothing here' } } } });
  assert.equal(JSON.parse(missing.body.result.content[0].text).applied, false);
});

test('add_item brings a bought item back with its own generation', async () => {
  const seen = [];
  const dispatch = gateway({ onCall: (route, value) => { if (route.action === 'operations') seen.push(value.operations); } });
  const back = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'add_item', arguments: { name: 'Milk' } } } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].length, 1);
  assert.deepEqual(seen[0][0], { kind: 'add', name: 'Milk', operationId: seen[0][0].operationId, generation: snapshot.items[1].generation });
  assert.equal(JSON.parse(back.body.result.content[0].text).applied, true);
  const present = await call(gateway(), { headers: { authorization }, body: { jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'add_item', arguments: { name: 'Cottage cheese' } } } });
  assert.equal(JSON.parse(present.body.result.content[0].text).applied, false);
  assert.match(JSON.parse(present.body.result.content[0].text).reason, /already on the list/);
});

test('add_item keeps a bought item\'s note when the call only sends an amount', async () => {
  const seen = [];
  const read = { ...snapshot, items: [{ name: 'Yellow cheese', active: false, generation: randomUUID(), quantity: 0.5, unit: 'kg', note: 'Emek, sliced at the counter', rank: 1, lastBought: 359, purchases: [{ quantity: 0.5, note: 'Emek, sliced at the counter', unit: 'kg' }] }] };
  const dispatch = gateway({ read, onCall: (route, value) => { if (route.action === 'operations') seen.push(value.operations); } });
  const back = await call(dispatch, { headers: { authorization }, body: { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'add_item', arguments: { name: 'Yellow cheese', quantity: 1, unit: 'kg' } } } });
  assert.equal(seen[0][0].kind, 'add');
  assert.equal(seen[0][1].kind, 'edit');
  assert.equal(seen[0][1].note, 'Emek, sliced at the counter', 'the stored note must survive an amount-only add');
  assert.equal(seen[0][1].quantity, 1);
  assert.equal(JSON.parse(back.body.result.content[0].text).applied, true);
  const fresh = await call(gateway({ onCall: (route, value) => { if (route.action === 'operations') seen.push(value.operations); } }), { headers: { authorization }, body: { jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'add_item', arguments: { name: 'Paper towels', quantity: 2, unit: 'each' } } } });
  assert.equal(seen[1][1].note, '', 'a new item still starts with no note');
  assert.equal(JSON.parse(fresh.body.result.content[0].text).applied, true);
});

test('add_item sends the add and its details as one batch', async () => {
  const seen = [];
  const dispatch = gateway({ onCall: (route, value) => { if (route.action === 'operations') seen.push(value.operations); } });
  const body = { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'add_item', arguments: { name: 'Bread', note: 'Sourdough', quantity: 2, unit: 'each' } } };
  const result = await call(dispatch, { headers: { authorization }, body });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].length, 2);
  assert.equal(seen[0][0].kind, 'add');
  assert.equal(seen[0][1].kind, 'edit');
  assert.equal(seen[0][1].generation, seen[0][0].operationId);
  assert.equal(JSON.parse(result.body.result.content[0].text).applied, true);
});

test('a caller over its budget is refused before any key is examined', async () => {
  const result = await call(gateway(), { headers: { authorization }, body: { jsonrpc: '2.0', id: 7, method: 'tools/list' } });
  assert.equal(result.status, 200);
  const handler = makeMcpHandler({ dispatch: gateway(), limit: async () => false });
  const res = { headers: {} };
  const req = Object.assign(Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' })]), {
    method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json', authorization },
  });
  await handler(req, { setHeader: (k, v) => { res.headers[k.toLowerCase()] = v; }, set statusCode(v) { res.status = v; }, end(v) { res.body = v; } });
  assert.equal(res.status, 429);
  assert.equal(res.headers['retry-after'], '60');
});
