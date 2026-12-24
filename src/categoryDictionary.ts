// Original starter lexicon, not copied from a catalog. Ambiguous stems are intentional omissions.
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
export type Match = { category: Department; source: 'base' | 'personal' | 'unknown' };
export const categoryLabel = (department: Department, language: 'he' | 'en') => departments[department][language === 'he' ? 0 : 1];

const terms: Record<Exclude<Department,'unknown'>, string> = {
  produce: 'עגבנייה|עגבניה|עגבניות|עגבניות שרי|מלפפון|מלפפונים|בצל|בצל ירוק|שום|גזר|פלפל אדום|גמבה|חסה|כרובית|ברוקולי|תרד|חציל|קישוא|קישואים|סלק|תפוח אדמה|תפוחי אדמה|בטטה|אבוקדו|לימון|תפוח עץ|תפוחי עץ|בננה|בננות|תפוז|תפוזים|קלמנטינה|ענבים|תותים|אבטיח|מלון|מנגו|פטרוזיליה|כוסברה|שמיר|נענע|פטריות|אוכמניות|cherry tomatoes|bananas|avocado',
  bakery: 'לחם|לחם מחמצת|לחם מלא|לחמנייה|לחמניות|פיתה|פיתות|באגט|בייגל|חלה|חלות|קרואסון|מצות|sourdough bread|bread',
  dairy: 'חלב|גבינה|גבינה צהובה|גבינה לבנה|קוטג׳|יוגורט|לבן|שמנת|שמנת חמוצה|שמנת מתוקה|חמאה|מוצרלה|פרמזן|פטה|ריקוטה|לבנה|ביצה|ביצים|משקה שיבולת שועל|חלב שיבולת שועל|חלב שקדים|חלב סויה|milk|eggs|cheese',
  meat: 'עוף|חזה עוף|שוקי עוף|פרגיות|הודו|בשר טחון|בקר טחון|סטייק|שניצל עוף|נקניקיות|סלמון|דניס|אמנון|טונה טרייה|פילה דג|פסטרמה',
  pantry: 'אורז|אורז בסמטי|פסטה|ספגטי|פתיתים|קוסקוס|קינואה|בורגול|עדשים|גרגרי חומוס|שעועית יבשה|קמח|סוכר|מלח|פלפל שחור|פפריקה|כמון|קינמון|שמן זית|שמן קנולה|טחינה|רסק עגבניות|קטשופ|חרדל|מיונז|רוטב סויה|חומץ|שיבולת שועל|קורנפלקס|שימורי טונה|טונה בשימורים|תירס בשימורים|עגבניות מרוסקות|דבש|קמח שקדים|אבקת אפייה|pasta|olive oil',
  frozen: 'אפונה קפואה|ברוקולי קפוא|תירס קפוא|ירקות קפואים|פיצה קפואה|צ׳יפס קפוא|פירות קפואים|דובדבנים קפואים|גלידה|ארטיק|סורבה|בצק עלים קפוא|ג׳חנון קפוא',
  snacks: 'במבה|ביסלי|צ׳יפס|חטיף תפוחי אדמה|שוקולד|שוקולד מריר|עוגיות|ופלים|בייגלה|פופקורן|סוכריות|חלבה|חטיף אנרגיה|קרקרים',
  drinks: 'מים מינרליים|מים מוגזים|סודה|מיץ תפוזים|מיץ תפוחים|קולה|תה|תה ירוק|קפה|קפה נמס|קפה שחור|קפסולות קפה|בירה|יין אדום|יין לבן',
  cleaning: 'נוזל כלים|סבון כלים|טבליות למדיח|אבקת כביסה|ג׳ל כביסה|מרכך כביסה|אקונומיקה|מנקה רצפות|נייר טואלט|מגבות נייר|שקיות אשפה|ניילון נצמד|נייר אפייה|רדיד אלומיניום|ספוג כלים',
  care: 'שמפו|מרכך שיער|סבון גוף|סבון ידיים|משחת שיניים|מברשת שיניים|חוט דנטלי|דאודורנט|קרם לחות|קרם הגנה|סכיני גילוח|תחבושות היגייניות',
  baby: 'חיתולים|חיתולי תינוק|מגבוני תינוק|מגבונים לתינוק|תמ״ל|פורמולה לתינוק|מחית לתינוק|בקבוק לתינוק|מוצץ',
  pets: 'אוכל לכלב|אוכל לחתול|מזון לכלבים|מזון לחתולים|חטיף לכלב|חול לחתולים|שימורים לחתול',
};
export const categoryKey = (name: string) => name.normalize('NFC').replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/gu,'')
  .replace(/[׳’'״“"]/gu,'').replace(/[\u05BE–-]/gu,' ').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().replace(/\s+/gu,' ').toLowerCase().normalize('NFC');
const base = new Map<string,Department>();
for (const category of departmentOrder) if (category !== 'unknown') for (const term of terms[category].split('|')) {
  const key = categoryKey(term);
  if (base.has(key)) throw new Error('Duplicate category dictionary entry');
  base.set(key,category);
}
export const dictionarySize = base.size;
const safeStems = new Set(['חלב','גבינה צהובה','יוגורט','אורז','עדשים','עגבניות שרי','שמן זית','פסטה','נוזל כלים','קפה נמס','לחם מחמצת']);
const avoidStem = /(?:^| )(?:קפוא(?:ה|ים|ות)?|שימורים|משומר(?:ת|ים|ות)?|מרוכז|לתינוק)(?: |$)/u;
export function categorize(name: string, personal?: ReadonlyMap<string,Override>): Match {
  const key = categoryKey(name);
  const custom = personal?.get(key);
  if (custom) return { category: custom.category, source: 'personal' };
  const exact = base.get(key);
  if (exact) return { category: exact, source: 'base' };
  if (!avoidStem.test(key)) {
    const stem = [...safeStems].find(match => key.startsWith(`${match} `));
    if (stem) return { category: base.get(stem)!, source: 'base' };
  }
  return { category: 'unknown', source: 'unknown' };
}
