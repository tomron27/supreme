import type { Department } from './categoryDictionary.ts';

// Generic Hebrew given names and common spellings, not learned from account
// contacts or shopping rows. A name by itself never implies a category.
const recipientNames = new Set(`
אביב אביגיל אביה אביעד אביתר אבנר אבשלום אגם אדם אדר אהוד אוהד אודליה אוהב אורי אוריה אוריאל אורלי אורן אורית
אופיר אופירה אופק אושר אחינועם אחיה אילה אייל איילה אילון איתי איתן אלה אלומה אלון אליה אליאל אליאנה אלישבע אלמוג אלמה אלעד אלונה אלינור
אמיר אמילי אמיתי אמנון אפרת ארבל ארז אריאל אריה אסף אסתר אשחר בארי בן בר בתיה גאיה גבריאל גולן גיא גיל גילה גל גלי גלעד גפן גרשון
דביר דולב דן דניאל דניאלה דנה דור דורי דורון הדר הוד הודיה הילה הראל זהר זוהר זיו חן חנה טוהר טל טלי טליה יאיר יהב יהודה יהלי יהונתן יובל
יואב יואלה יואל יונתן יונת יוחאי יותם יזהר יהל יעל יערה יפעת יצחק יקיר ירדן ירון ישראל ישי ישעיהו כרם כרמל
לאה להב לוטם ליאור ליאה ליאם ליאת ליאן ליבי ליה ליהי לילך לינוי ליעד לירן לירון לירז לירוי
מאור מאיה מאיר מאירב מור מוריה מורן מיה מיכאל מיכאלה מיכה מיכל מעין מעיין מירב מירי מיטל מלאכי מתן מתניה
נדב נגה נוגה נוה נווה נועם נעם נועה נעה נטע ניב נויה נוי נילי ניר נירה ניתאי נמרוד נעמי נרי נתנאל
סהר סער סיון סמדר סתיו עדי עדיה עוז עידו עידן עילי עילאי עינב עמית עמנואל עמנואלה עמרי עומרי עומר עפרי עופרי עידית ענבר ענבל ענת
פאר פלג צופיה צוף צור צליל קדם קשת ראם רביב רבקה רגב רון רונה רוני רונן רות רותי רעות רועי רותם רום רימון רינה רינת רחל רם רני רניי
שגב שוהם שהם שחר שי שירה שיר שילת שירי שלו שלהב שלום שני שרון שרה תאיר תגל תהילה תהל תום תומר תימור תכלת תמיר תמר
`.trim().split(/\s+/u));

const diaperStem = '(?:חיתול(?:ים|י)?|טיטול(?:ים)?)';
const diaperKind = '(?:לילה|שחייה|שחיה|בד|רב פעמיים|חד פעמיים)';
const diaperSize = '(?: מידה (?:[0-8]\\+?|nb|xs|s|m|l|xl|xxl))?';
const diaperHead = `${diaperStem}(?: ${diaperKind})?`;
const recipientPrefix = '(?:ל|(?:בשביל|עבור|של) ה?)';
const diaperPet = new RegExp(`^${diaperHead} ${recipientPrefix}(?:כלב(?:ים|ה|ות)?|חתול(?:ים|ה|ות)?|גור(?:ים)?|גורת כלבים|חיות מחמד)${diaperSize}$`,'u');
const diaperHuman = new RegExp(`^${diaperHead} ${recipientPrefix}(?:ילד(?:ה|ים|ות)?|תינוק(?:ת|ות)?|פעוט(?:ה|ים|ות)?|מבוגר(?:ת|ים|ות)?)(?: שלי| שלנו)?${diaperSize}$`,'u');
const diaperRecipient = new RegExp(`^${diaperHead} (?:ל|(?:בשביל|עבור|של) )([א-ת]+)${diaperSize}$`,'u');

// Only a head that already identifies a personal-care item may accept these
// qualifiers. Do not infer an aisle for bare סבון or change dish/laundry soap.
const bodyWash = '(?:סבון|סבוני|סבונים) (?:גוף|לגוף|רחצה|לרחצה)|(?:גל|תחליב|קצף) (?:רחצה|לרחצה)';
const audience = 'ל(?:גבר(?:ים)?|אישה|אשה|נשים|ילד(?:ה|ים|ות)?|תינוק(?:ת|ות)?|פעוט(?:ה|ים|ות)?|כל המשפחה)';
const washDetail = '(?:לעור (?:רגיש|יבש|רגיל)|ללא (?:בישום|סבון|צבע)|עם לחות|בריח (?:וניל|לבנדר|קוקוס|לימון))';
const qualifiedBodyWash = new RegExp(`^(?:${bodyWash})(?: ${audience}(?: ${washDetail})?| ${washDetail}(?: ${audience})?)$`,'u');

// Bare plural is common grocery shorthand for scrubbing pads. Other forms need
// a cleaning cue; explicit sewing, straps and hook-and-loop tape stay unknown.
const scrubbers = /^(?:סקוצים|(?:סקוץ|סקוצ|סקוצים|סקוטש|סקוטשים|ספוגי קרצוף|ספוגית קרצוף) (?:לכלים|לשטיפת כלים|לניקוי(?: (?:כלים|סירים|מחבתות|כיריים))?|לסירים|למחבתות|לקרצוף(?: כלים)?))$/u;

export function matchNaturalShoppingPhrase(product: string): Department | undefined {
  if (diaperPet.test(product)) return 'pets';
  if (diaperHuman.test(product)) return 'care';
  const givenName = diaperRecipient.exec(product)?.[1];
  if (givenName && recipientNames.has(givenName)) return 'care';
  if (qualifiedBodyWash.test(product)) return 'care';
  if (scrubbers.test(product)) return 'cleaning';
  return undefined;
}
