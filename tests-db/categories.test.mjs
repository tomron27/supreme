import assert from 'node:assert/strict';
import {readFileSync} from "node:fs";
import test from 'node:test';
import {fixture,challenge} from './category-fixture.mjs';
import {categorize, categoryKey} from '../src/categoryDictionary.ts';

test('written shopping fixtures match departments and leave unknown terms alone', () => {
  for (const [expected,names] of Object.entries(fixture)) for (const name of names) assert.equal(categorize(name).category,expected,name);
});

test('personal assignments still win, including explicitly uncategorized', () => {
  const name='שמן זית כתית מעולה 750 מ״ל',key=categoryKey(name);
  const custom=new Map([[key,{key,name,category:'unknown'}]]);
  assert.deepEqual(categorize(name,custom),{category:'unknown',source:'personal'});
  assert.equal(categorize(name).category,'pantry');
});

test('separate challenge set retains coverage and unknown terms', () => {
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

test('exact pack variants remain exact before keyword matching', () => {
  for (const [input,category] of [
    ['גזר ארוז','produce'], ['גזרים ארוזים','produce'], ['גבינה ארוזה','dairy'], ['עוגיות ארוזות','snacks'],
    ['גזר ארוז 500 גרם','produce'], ['2 אריזות גזר ארוז','produce'],
    ['אפונה קפואה','frozen'], ['אפונה קפואה ארוזה','frozen'], ['טונה בשימורים','pantry'], ['טונה בשימורים ארוזה','pantry'],
  ]) assert.deepEqual(categorize(input),{category,source:'base'},input);
  for (const [input,category] of [['גזר קפוא','produce'],['גזר בשימורים','produce'],['קרקרים לא ארוזים','snacks'],['סבון גוף לנשים ארוז','care'],['ארוז גזר','produce'],['גזר ארוז ארוז','produce']])
    assert.deepEqual(categorize(input),{category,source:'flexible'},input);
  assert.deepEqual(categorize('מתנה ארוזה'),{category:'unknown',source:'unknown'});
  const name='גזר ארוז',key=categoryKey(name);
  const personal=new Map([[key,{key,name,category:'unknown'}]]);
  assert.deepEqual(categorize(name,personal),{category:'unknown',source:'personal'});
  const bare='גזר';
  assert.deepEqual(categorize(name,new Map([[bare,{key:bare,name:bare,category:'unknown'}]])),{category:'produce',source:'base'});
});


test('dictionary words and phrases can assign a category anywhere in an item name', () => {
  for (const [input, category, source='flexible'] of [
    ['גבינת נפוליאון 9%','dairy'], ['גבינה טבעונית','dairy','base'], ['גבינה טבעונית קלאסית','dairy'],
    ['טרסיס אקונומיקה','cleaning'], ['תרסיס / אקונומיקה','cleaning'], ['מותג־גזר','produce'],
    ['ניוקי','pantry','base'], ['ניוקי קפוא','frozen','base'], ['מותג ניוקי קפוא','frozen'],
    ['חיתולים לכלבים','care','base'], ['חיתולים למחסן','care'], ['ארגז חיתולים לכלבים גדול','care'],
    ['חטיף בטעם גבינה','snacks'], ['גבינה עם חטיף','dairy'], ['גבינה וחטיף לכלב','dairy'],
    ['גבינה עם חטיף לכלב','pets'], ['מותג ביתי סבון גוף','care'], ['מותג חדש תה ירוק','drinks'],
    ['חלה לכבוד שבת','bakery'], ['הקצב / בשר טחון','meat'], ['מארז מוצץ','baby'],
    ['Cleaned up SOURDOUGH BREAD','bakery'], ['מתנה גבינותינו','unknown','unknown'],
    ['משהו לחדר','unknown','unknown'],
  ]) assert.deepEqual(categorize(input),{category,source},input);
});

test('packaged and personal full names win over an embedded keyword', () => {
  const name = 'גבינת נפוליאון 9%', key = categoryKey(name);
  for (const category of ['snacks','unknown']) {
    const personal = new Map([[key,{name,key,category}]]);
    assert.deepEqual(categorize(name, personal), {category,source:'personal'});
    assert.deepEqual(categorize('גבינת נפוליאון 5%', personal), {category:'dairy',source:'flexible'});
  }
  assert.deepEqual(categorize('2 חבילות של ניוקי קפוא'), {category:'frozen',source:'base'});
});
