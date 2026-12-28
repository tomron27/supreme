import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import handler from '../api/v1/[...path].mjs';

async function call({ method = 'GET', url = '/api/v1/lists', body } = {}) {
  const result = { headers: {} };
  const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    method, url, headers: { 'content-type': 'application/json', authorization: 'Bearer sup_v1_' + 'a'.repeat(64) },
  });
  await handler(req, {
    setHeader: (key, value) => { result.headers[key.toLowerCase()] = value; },
    set statusCode(value) { result.status = value; },
    end(value) { result.body = value === undefined ? undefined : JSON.parse(value); },
  });
  return result;
}

test('every old agent REST route answers 410 and points at the MCP endpoint', async () => {
  for (const url of ['/api/v1/lists', '/api/v1/agent-setup', '/api/v1/lists/9deac85a-ada5-48b2-96b1-dc40bd1bb794/items', '/api/v1/lists/x/operations']) {
    for (const method of ['GET', 'POST']) {
      const response = await call({ method, url, body: method === 'POST' ? { code: 'x' } : undefined });
      assert.equal(response.status, 410, `${method} ${url}`);
      assert.deepEqual(response.body, {
        error: 'gone',
        message: 'The agent REST API has moved. Connect agents to POST /api/mcp and see /mcp.md.',
        mcp: '/api/mcp',
        documentation: '/mcp.md',
      });
      assert.equal(response.headers['link'], '</mcp.md>; rel=service-doc');
      assert.equal(response.headers['cache-control'], 'no-store');
    }
  }
});
