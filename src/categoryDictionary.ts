// Match personal choices, then exact aliases, then product keywords.
import { hebrewCategoryTerms } from './categoryTerms.he.ts';
import { buildHebrewTypoMatcher } from './categoryTypo.ts';
import { matchNaturalShoppingPhrase } from './categoryNatural.he.ts';
export const departments = {
  produce: ['פירות וירקות', 'Fruit & veg'], bakery: ['לחם ומאפים', 'Bakery'], dairy: ['חלב, גבינות וביצים', 'Dairy & eggs'],
  meat: ['בשר, עוף ודגים', 'Meat, poultry & fish'], pantry: ['מזווה ובישול', 'Pantry'], frozen: ['קפואים', 'Frozen'],
  snacks: ['חטיפים ומתוקים', 'Snacks & sweets'], drinks: ['משקאות וקפה', 'Drinks & coffee'], cleaning: ['ניקיון ונייר', 'Cleaning & paper'],
  care: ['טיפוח והיגיינה', 'Personal care'], baby: ['תינוקות', 'Baby'], pets: ['חיות מחמד', 'Pets'], unknown: ['ללא קטגוריה', 'Uncategorized'],
} as const;
export type Department = keyof typeof departments;
export const departmentOrder = Object.keys(departments) as Department[];
export const isDepartment = (value: string): value is Department => Object.hasOwn(departments, value);
export type Override = { key: string; name: string; category: Department };
export type Match = { category: Department; source: 'base' | 'flexible' | 'personal' | 'unknown' };
export const categoryLabel = (department: Department, language: 'he' | 'en') => departments[department][language === 'he' ? 0 : 1];

const terms: Record<Exclude<Department,'unknown'>, string> = {
  produce: 'עגבנייה|עגבניה|עגבניות|עגבניות שרי|מלפפון|מלפפונים|בצל|בצל ירוק|שום|גזר|פלפל אדום|גמבה|חסה|כרובית|ברוקולי|תרד|חציל|קישוא|קישואים|סלק|תפוח אדמה|תפוחי אדמה|בטטה|אבוקדו|לימון|תפוח עץ|תפוחי עץ|בננה|בננות|תפוז|תפוזים|קלמנטינה|ענבים|תותים|אבטיח|מלון|מנגו|פטרוזיליה|כוסברה|שמיר|נענע|פטריות|אוכמניות|cherry tomatoes|bananas|avocado|מלפפון פרסי|מלפפונים פרסיים|עגבניות תמר|עגבניות מגי|קולורבי|קולרבי|קייל|פטריות שמפיניון|פטריות פורטובלו|תפוחים ירוקים|תפוחים אדומים|אפרסק|אפרסקים|נקטרינה|נקטרינות|אגס|אגסים|רימון|רימונים|קיווי|שזיפים|משמש|אפרסמון|כרוב|כרוב לבן|כרוב סגול|צנונית|כרישה|סלרי|אספרגוס|דלורית|דלעת|גזר גמדי|נבטים|בזיליקום|רוקט|כוסברה טרייה',
  bakery: 'לחם|לחם מחמצת|לחם מלא|לחמנייה|לחמניות|פיתה|פיתות|באגט|בייגל|חלה|חלות|קרואסון|מצות|sourdough bread|bread|לחם כוסמין|לחמניות המבורגר|לחמניות נקניקייה|טורטיה|טורטיות|טורטיות תירס|בגט|לחם פרוס|פיתות כוסמין|לחם שיפון|לחם ללא גלוטן|לחם קל|לחם שחור|בריוש|לחמניות כוסמין|לחמניית המבורגר',
  dairy: 'חלב|גבינה|גבינה צהובה|גבינה לבנה|קוטג׳|יוגורט|לבן|שמנת|שמנת חמוצה|שמנת מתוקה|חמאה|מוצרלה|פרמזן|פטה|ריקוטה|לבנה|ביצה|ביצים|משקה שיבולת שועל|חלב שיבולת שועל|חלב שקדים|חלב סויה|milk|eggs|cheese|גבינה בולגרית|גבינת שמנת|גבינה מותכת|גבינת עיזים|מוצרלת באפלו|מסקרפונה|גאודה|גאודה פרוסה|יוגורט עיזים|יוגורט יווני|אשל|גיל|מעדן חלב|מעדני חלב|חלב עיזים|שמנת לבישול|קרם פרש|אצבעות מוצרלה|חלב ללא לקטוז|חלב נטול לקטוז|חלב מועשר|חלב דל שומן|יוגורט טבעי|יוגורט ביו|יוגורט ללא סוכר',
  meat: 'עוף|חזה עוף|שוקי עוף|פרגיות|הודו|בשר טחון|בקר טחון|סטייק|שניצל עוף|נקניקיות|סלמון|דניס|אמנון|טונה טרייה|פילה דג|פסטרמה|עוף שלם|פרגית|בשר בקר טחון|סלמון טרי|פילה אמנון|כבד עוף|כבד בקר|קורקבנים|כרעיים|כנפיים|כנפי עוף|קבב|קבב בקר|כתף בקר|אנטריקוט|צלעות כבש|טונה אדומה|מושט|דג דניס|פילה סלמון|דג סלמון',
  pantry: 'אורז|אורז בסמטי|פסטה|ספגטי|פתיתים|קוסקוס|קינואה|בורגול|עדשים|גרגרי חומוס|שעועית יבשה|קמח|סוכר|מלח|פלפל שחור|פפריקה|כמון|קינמון|שמן זית|שמן קנולה|טחינה|רסק עגבניות|קטשופ|חרדל|מיונז|רוטב סויה|חומץ|שיבולת שועל|קורנפלקס|שימורי טונה|טונה בשימורים|תירס בשימורים|עגבניות מרוסקות|דבש|קמח שקדים|אבקת אפייה|pasta|olive oil|טחינה גולמית|פסטה פנה|פסטה פוזילי|פסטה מקמח מלא|שימורי חומוס|רוטב עגבניות לפסטה|עדשים כתומות|עדשים ירוקות|אורז מלא|אורז יסמין|אורז פרסי|שמן זית כתית מעולה|שמן חמניות|שמן שומשום|חומץ בלסמי|חלב קוקוס|קרם קוקוס|חמאת בוטנים|חמאת שקדים|ריבה|סילאן|מייפל|רסק תפוחים|פירורי לחם|שמרים יבשים|סודה לשתייה|מלח גס|קמח תופח|קמח מלא|קורנפלור|זיתים|מלפפון חמוץ|מלפפונים חמוצים|שימורי שעועית|עדשים שחורות|רוטב עגבניות|רסק עגבניות מרוכז|חרדל דיז׳ון|אטריות|אטריות אורז|פתיתי שיבולת שועל|גרנולה|אורז עגול|אורז לבן|פסטה ללא גלוטן|שמן זית כתית',
  frozen: 'אפונה קפואה|ברוקולי קפוא|תירס קפוא|ירקות קפואים|פיצה קפואה|צ׳יפס קפוא|פירות קפואים|דובדבנים קפואים|גלידה|ארטיק|סורבה|בצק עלים קפוא|ג׳חנון קפוא|שעועית ירוקה קפואה|בורקס קפוא|מנגו קפוא|אדממה קפואה|אדממה|מיקס ירקות קפוא|קוביות קרח|תותים קפואים|שניצל קפוא|לחמניות קפואות|לחם קפוא|פילה סלמון קפוא|גלידת וניל|במיה קפואה',
  snacks: 'במבה|ביסלי|צ׳יפס|חטיף תפוחי אדמה|שוקולד|שוקולד מריר|עוגיות|ופלים|בייגלה|פופקורן|סוכריות|חלבה|חטיף אנרגיה|קרקרים|שוקולד חלב|שוקולד לבן|גרעיני חמנייה קלויים|עוגיות שוקולד צ׳יפס|ביסקוויטים|ביסקוויט|חטיף חלבון|שקדים קלויים|אגוזי קשיו קלויים|גרעיני דלעת קלויים|חטיפי גרנולה|פריכיות אורז|בייגלה מקלות|סוכריות גומי|מרשמלו|תפוצ׳יפס|ביסלי גריל|במבה נוגט',
  drinks: 'מים מינרליים|מים מוגזים|סודה|מיץ תפוזים|מיץ תפוחים|קולה|תה|תה ירוק|קפה|קפה נמס|קפה שחור|קפסולות קפה|בירה|יין אדום|יין לבן|מיץ תפוזים סחוט|משקה אנרגיה|קפה טחון|תה קמומיל|משקה סויה|סודה בטעמים|קפה נטול קפאין|פולי קפה|קפסולות אספרסו|תה נענע|בירה שחורה|משקה שקדים|משקה מוגז|ספרייט|קולה זירו|מיץ ענבים|יין רוזה|מים בטעמים',
  cleaning: 'נוזל כלים|סבון כלים|טבליות למדיח|אבקת כביסה|ג׳ל כביסה|מרכך כביסה|אקונומיקה|מנקה רצפות|נייר טואלט|מגבות נייר|שקיות אשפה|ניילון נצמד|נייר אפייה|רדיד אלומיניום|ספוג כלים|נוזל לשטיפת כלים|שקיות זבל|נייר סופג|מסיר שומנים|מבשם כביסה|טבליות למדיח כלים|קפסולות כביסה|כדורי כביסה|מגבונים לניקוי|מטליות ניקוי|מטלית מיקרופייבר|מסיר אבנית|מנקה חלונות|מלח למדיח|נוזל הברקה למדיח|כפפות ניקיון|נרות חימום|מטהר אוויר|נוזל כלים מרוכז',
  care: 'שמפו|מרכך שיער|סבון גוף|סבון ידיים|משחת שיניים|מברשת שיניים|חוט דנטלי|דאודורנט|קרם לחות|קרם הגנה|סכיני גילוח|תחבושות היגייניות|שמפו יבש|מי פה|סבון מוצק|ג׳ל רחצה|קרם ידיים|קרם גוף|תחליב גוף|קרם פנים|קרם פנים לחות|שפתון לחות|נייר טישו לפנים|טמפונים|מי מיסלר|מברשות שיניים|סבון פנים|קרם לחות לפנים|דאודורנט רול און|חיתולים|חיתולי תינוק|חיתולים לתינוק|מגבוני תינוק|מגבונים לתינוק|משחת החתלה|קרם החתלה|שמפו לתינוק',
  baby: 'תמ״ל|פורמולה לתינוק|מחית לתינוק|בקבוק לתינוק|מוצץ|מוצצים|דייסה לתינוק|דייסת אורז לתינוק|בקבוקי תינוק|סינר לתינוק',
  pets: 'אוכל לכלב|אוכל לחתול|מזון לכלבים|מזון לחתולים|חטיף לכלב|חול לחתולים|שימורים לחתול|אוכל לכלבים בוגרים|חטיפים לכלבים|מזון יבש לחתולים|שקיות צרכים לכלב|חול מתגבש לחתולים|מזון יבש לכלבים|מזון רטוב לחתולים|חטיף לחתול|חטיפים לחתולים|שימורים לכלב|שימורים לכלבים|חול קריסטל לחתול',
};
export const categoryKey = (name: string) => name.normalize('NFC').replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/gu,'')
  .replace(/[׳’'״“"]/gu,'').replace(/[\u05BE–-]/gu,' ').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().replace(/\s+/gu,' ').toLowerCase().normalize('NFC');
const base = new Map<string,Department>();
for (const category of departmentOrder) if (category !== 'unknown') for (const term of terms[category].split('|')) {
  const key = categoryKey(term);
  if (base.has(key)) throw new Error('Duplicate category dictionary entry');
  base.set(key,category);
}
for (const category of departmentOrder) if (category !== 'unknown') {
  for (const term of hebrewCategoryTerms[category].trim().split(/[|\n]/u)) {
    const key = categoryKey(term);
    if (!key || base.has(key)) throw new Error('Invalid or duplicate Hebrew category dictionary entry');
    base.set(key, category);
  }
}
export const dictionarySize = base.size;
// Use complete dictionary terms as keywords; do not split multiword aliases into generic words.
const keywordTokens = (value: string) => value.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const keywords = new Map<string, { tail: string[]; category: Department }[]>();
for (const [key, category] of base) {
  const [first, ...tail] = keywordTokens(key);
  if (!first) continue;
  const entries = keywords.get(first) ?? [];
  entries.push({ tail, category });
  keywords.set(first, entries);
}
function matchKeyword(value: string): Department | undefined {
  const words = keywordTokens(value);
  let best: Department | undefined;
  let longest = -1;
  for (let i=0; i<words.length; i++) {
    for (const {tail, category} of keywords.get(words[i]) ?? []) {
      // More words wins; for equally specific hits prefer the first in the item name.
      if (tail.length > longest && tail.every((word, offset) => word === words[i+offset+1])) {
        best = category;
        longest = tail.length;
      }
    }
  }
  return best;
}
const matchTypo = buildHebrewTypoMatcher(base);
// A trailing numeric pack size needs a recognized unit.
const packageSize = /(?:[,，] ?| )\d+(?:[.,]\d+)? ?(?:קג|קילו(?:גרם)?|גרם|גר|ג|מל|מיליליטר|ליטר|יח(?:ידות)?|kg|g|ml|l|pcs)(?:[.)])?$/u;
// Allow a leading integer only when it names an unambiguous count/container.
// An unknown remainder stays unknown; leading weights and bare counts are not accepted.
const packageCount = /^(?:[1-9]\d{0,2}) (?:יח(?:ידה|ידות)?|חביל(?:ה|ות)|אריז(?:ה|ות)|בקבו(?:ק|קים)|קופס(?:ה|אות)|שק(?:ית|יות))(?: של)? /u;
// These words describe packaging, unlike preparations such as frozen or canned.
const packageWord = / ארוז(?:ה|ים|ות)?$/u;
const wipeException = /^מגבונים (?:לחצר|לאוטו|לרכב|למחסן|לעבודה|לבית הספר)$/u;
const modifiers: [RegExp, Department][] = [
  [/^(?:חלב|יוגורט(?: יווני)?|קוטג|גבינה לבנה|שמנת(?: לבישול)?) \d{1,2}(?:[.,]\d+)?%$/u,'dairy'],
  [/^ביצים (?:s|m|l|xl|קטנות|בינוניות|גדולות|אורגניות|חופש)$/u,'dairy'],
  [/^(?:עגבניות שרי|מלפפונים|תפוחי אדמה|בצל|גזר) (?:קטנ(?:ות|ים)|גדול(?:ות|ים)|אורגני(?:ים|ות)?)$/u,'produce'],
  [/^(?:שמפו|סבון גוף|סבון ידיים|קרם לחות) (?:ללא מלחים|ללא בישום|ללא סולפטים|לעור רגיש)$/u,'care'],
  [/^(?:חיתול(?:ים|י)?|טיטול(?:ים)?)(?: (?:לתינוק(?:ת|ות)?|לפגים|למבוגרים))? מידה (?:[0-8](?:\+)?|nb|xs|s|m|l|xl|xxl)$/u,'care'],
  [/^(?:תמל|פורמולה לתינוק(?:ות)?) שלב [1-3]$/u,'baby'],
];
export function categorize(name: string, personal?: ReadonlyMap<string,Override>): Match {
  const key = categoryKey(name);
  const custom = personal?.get(key);
  if (custom) return { category: custom.category, source: 'personal' };
  const unpacked = key.replace(packageCount,'').replace(packageSize,'').trimEnd();
  const exact = base.get(key) ?? base.get(unpacked);
  if (exact) return { category: exact, source: 'base' };
  const withoutPackageWord = unpacked.replace(packageWord, '');
  // Strip one word only, and only accept an exact built-in name, never a guess.
  const packaged = withoutPackageWord !== unpacked ? base.get(withoutPackageWord) : undefined;
  if (packaged) return { category: packaged, source: 'base' };
  // A wipe named for the yard, the car or a pet is not a baby wipe.
  if (wipeException.test(unpacked)) return { category: 'unknown', source: 'unknown' };
  const variant = modifiers.find(([pattern]) => pattern.test(unpacked));
  if (variant) return { category: variant[1], source: 'base' };
  const flexible = matchKeyword(unpacked) ?? matchNaturalShoppingPhrase(unpacked) ?? matchTypo(unpacked);
  if (flexible) return { category: flexible, source: 'flexible' };
  return { category: 'unknown', source: 'unknown' };
}
