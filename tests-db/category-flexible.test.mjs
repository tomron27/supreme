import assert from 'node:assert/strict';
import test from 'node:test';
import { categorize, categoryKey } from '../src/categoryDictionary.ts';
import { buildHebrewTypoMatcher } from '../src/categoryTypo.ts';

const exampleSets = {
  care: ['חיתולים לתמר','טיטולים בשביל יובל','2 חבילות של חיתולים לדנה','חיתולים עבור רוני מידה 4+','חיתולים לילדה שלי','שמפוו לשיער יבש',
    'חיתולים לכלבות','חיתולים לחתול','חיתולים של הכלב','חיתולים לכלבים מידה 4','חיתולימ לכלבים','חיתולים למחסן','חיתולים לעבודה',
    'חיתולים לבית הספר','חיתולים לתרומה','חיתולים לבובה','חיתולים לרכבת','חיתולים לקורס שחייה','פח חיתולים','שמפו לעצלנים'],
  produce: ['עגבנוית שרי','עגבניותת','מלפפוון פרסי 500 גר׳'],
  pantry: ['שמן זיית','פלפל שחור גורס','2 חבילות של פסטה פנהה','טונה קפוה','טונה לקינוח','אורז לשיער','מארז פסטה שקיבלנו'],
  frozen: ['ברוקלי קפוא'],
  dairy: ['חיטה חלב','חלב לניקוי'],
  unknown: ['מגבונים לחצר','מגבונם','קלוריות','מבחן קפוא','קפא'],
};

for (const [department, names] of Object.entries(exampleSets)) {
  test(`natural and noisy names: ${department}`, () => {
    for (const name of names) assert.deepEqual(categorize(name),{
      category:department,source:department==='unknown'?'unknown':'flexible',
    },name);
  });
}

test('personal overrides short-circuit both flexible paths; exact and specific decisions stay exact', () => {
  for (const name of ['חיתולים לתמר','עגבנוית שרי']) {
    const key=categoryKey(name);
    const custom=new Map([[key,{ key,name,category:'unknown' }]]);
    assert.deepEqual(categorize(name,custom),{category:'unknown',source:'personal'});
  }
  for (const [name,category] of [['חיתולים לכלבים','care'],['חיתולים מידה 4+','care'],['טונה במים','pantry'],['טונה קפואה','frozen']]) {
    assert.deepEqual(categorize(name),{category,source:'base'});
  }
});

test('typo scores abstain when different departments tie, irrespective of duplicate votes', () => {
  const name='מוצר מלאכותי';
  const first = new Map([['מוצר מלכותי','a'],['מוצר מלאכותיי','a'],['מוצר מלאכופי','b']]);
  const equal = new Map([['מוצר מלאכותיי','a'],['מוצר מלאכיותי','b'],['מוצר מלאכותייי','a']]);
  assert.equal(buildHebrewTypoMatcher(first)(name),undefined);
  assert.equal(buildHebrewTypoMatcher(equal)(name),undefined);
});

test('only one edit may win, and a close two-edit runner-up can still block it', () => {
  const name='גבינת אגוזים מובחרת';
  const good = new Map([['גבינת אגוזים מובחנת','a']]);
  const close = new Map(good).set('גבינת אגיזים מובחסת','b');
  assert.equal(buildHebrewTypoMatcher(good)(name),'a');
  assert.equal(buildHebrewTypoMatcher(close)(name),undefined);
  assert.equal(buildHebrewTypoMatcher(new Map([['גבינת אגיזים מובחסת','b']]))(name),undefined);
});

test('recognized personal-care words win regardless of recipient; existing scrubber fallback still works', () => {
  const phrases = {
    care: ['סבון גוף לאישה','סבון גוף לגבר','סבון גוף לנשים','סבון גוף לגברים','סבון גוף לגבר 500 מ״ל','סבון גוף לילדים ללא בישום','סבון רחצה לכל המשפחה','ג׳ל רחצה ללא בישום לנשים','תחליב רחצה לעור רגיש לגברים','חיתולים לרונה','טיטולים לנעם','חיתולי שחייה לתאיר מידה 4+','חיתולי בד לפעוטה שלי','חיתולים לכלבים','חיתולי שחייה לכלב','חיתולים לחתולה מידה 4','סבון גוף לכלב','סבון גוף לשטיפת כלים','סבון גוף לבגדים','חיתולים לבובה','חיתולים לתרומה','חיתולים למסיבה','חיתולים לרכבת'],
    cleaning: ['סקוצים','סקוצ׳ים','סקוץ׳ לשטיפת כלים','סקוטש לניקוי סירים','סקוצ׳ים למחבתות'],
    unknown: ['סקוצ׳ים לנעליים','סקוצ׳ים לתפירה','סקוטש לווילון'],
  };
  for(const [department,names] of Object.entries(phrases)) for (const name of names) assert.equal(categorize(name).category,department,name);
});
