import assert from 'node:assert/strict';
import {readFileSync} from "node:fs";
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

const {sets: holdout} = JSON.parse(readFileSync(new URL('./category-holdout.json',import.meta.url),'utf8'));
for (const [set, entries] of Object.entries(holdout)) {
  test(`independently written category check: ${set}`, () => {
    for (const {input,expect,overrides = {}} of entries) {
      const personal = new Map(Object.entries(overrides).map(([name,category]) => {
        const key = categoryKey(name);
        return [key,{key,name,category}];
      }));
      assert.equal(categorize(input,personal).category,expect,input);
      if (personal.has(categoryKey(input))) assert.equal(categorize(input,personal).source,'personal',input);
    }
  });
}
