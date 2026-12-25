import type { Department } from './categoryDictionary.ts';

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
  if (qualifiedBodyWash.test(product)) return 'care';
  if (scrubbers.test(product)) return 'cleaning';
  return undefined;
}
