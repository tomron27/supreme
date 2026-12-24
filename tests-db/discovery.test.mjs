import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { spec } from '../docs/agent/openapi.mjs';

test('public discovery describes supported REST routes and the one-time setup exchange',async()=>{
  const landing=await readFile(new URL('../docs/agent/agent.html',import.meta.url),'utf8');
  assert.match(landing,/rel="service-desc" href="\/agent-api\.json"/);
  assert.match(landing,/Authorization: Bearer/);
  assert.match(landing,/Opening or previewing this page does not use the link/);
  assert.doesNotMatch(landing,/<script/i);
  assert.deepEqual(spec.paths['/agent-setup'].post.security,[]);
  assert.equal(spec.openapi,'3.1.0');
  assert.deepEqual(spec.servers,[{url:'/api/v1'}]);
  assert.deepEqual(spec.security,[{agentKey:[]}]);
  for(const [path,entry] of Object.entries(spec.paths)){
    const file=path.replace('{listId}','[listId]')+'.mjs';
    await readFile(new URL('../api/v1'+file,import.meta.url));
    assert.ok((entry.get||entry.post).responses['401']);
    assert.ok((entry.get||entry.post).responses['200']);
  }
});
