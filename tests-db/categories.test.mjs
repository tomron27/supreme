import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,challenge} from './category-fixture.mjs';
import {categorize, categoryKey} from '../src/categoryDictionary.ts';

test('written shopping fixtures match departments without guessing ambiguous names', () => {
  for (const [expected,names] of Object.entries(fixture)) for (const name of names) assert.equal(categorize(name).category,expected,name);
});

test('personal assignments still win, including explicitly uncategorized', () => {
  const name='שמן זית כתית מעולה 750 מ״ל',key=categoryKey(name);
  const custom=new Map([[key,{key,name,category:'unknown'}]]);
  assert.deepEqual(categorize(name,custom),{category:'unknown',source:'personal'});
  assert.equal(categorize(name).category,'pantry');
});

test('separate challenge set rejects false matches and retains improved coverage', () => {
  let covered=0;
  for (const [expected,names] of Object.entries(challenge)) for (const name of names) {
    const result=categorize(name).category;
    assert.ok(result==='unknown'||result===expected,`${name}: ${result}`);
    if(expected!=='unknown'&&result===expected) covered++;
  }
  assert.ok(covered>=19,`challenge coverage fell to ${covered}`);
});
