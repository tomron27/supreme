import { categoryKey } from './categoryDictionary';

// Display names, not classifier aliases: don't suggest spelling mistakes or
// promote every singular/plural variant into a different shopping option.
const products = [
  'עגבניות|עגבניות שרי|מלפפונים|בצל|בצל סגול|בצל ירוק|שום|גזר|חסה|כרוב|ברוקולי|כרובית|תרד|חצילים|קישואים|בטטה|תפוחי אדמה|אבוקדו|לימון|בננות|תפוחים|תפוזים|קלמנטינות|ענבים|תותים|אבטיח|מלון|מנגו|אפרסקים|אגסים|פטרוזיליה|כוסברה|שמיר|נענע|פטריות שמפיניון|אוכמניות',
  'לחם|לחם מחמצת|לחם מלא|לחם כוסמין|לחם ללא גלוטן|לחמניות|פיתות|חלה|טורטיות|באגט|קרואסון',
  'חלב|חלב ללא לקטוז|חלב סויה|חלב שקדים|חלב שיבולת שועל|גבינה לבנה|גבינה צהובה|גבינה בולגרית|קוטג׳|יוגורט|יוגורט יווני|שמנת לבישול|שמנת חמוצה|חמאה|מוצרלה|ביצים',
  'חזה עוף|שוקי עוף|עוף שלם|שניצל עוף|בשר טחון|סטייק|נקניקיות|סלמון|דניס|טונה בשימורים|פסטרמה',
  'אורז|אורז מלא|אורז בסמטי|אורז יסמין|פסטה|פסטה פנה|פסטה ללא גלוטן|פתיתים|קוסקוס|קינואה|עדשים|גרגרי חומוס|קמח|קמח מלא|סוכר|מלח|פלפל שחור|שמן זית|שמן זית כתית מעולה|שמן קנולה|טחינה|רסק עגבניות|רוטב עגבניות|חרדל|מיונז|קטשופ|רוטב סויה|חומץ בלסמי|שיבולת שועל|גרנולה|קורנפלקס|תירס בשימורים|דבש|חמאת בוטנים|ריבה',
  'אפונה קפואה|תירס קפוא|ירקות קפואים|גלידה|פיצה קפואה|במבה|ביסלי|צ׳יפס|שוקולד מריר|עוגיות|קרקרים|פופקורן|פריכיות אורז|מים מינרליים|מים מוגזים|מיץ תפוזים|תה ירוק|קפה|קפה נמס|קפסולות קפה|בירה|יין אדום|יין לבן',
  'נוזל כלים|טבליות למדיח|אבקת כביסה|ג׳ל כביסה|מרכך כביסה|אקונומיקה|נייר טואלט|מגבות נייר|שקיות אשפה|נייר אפייה|ספוג כלים|שמפו|סבון גוף|סבון ידיים|משחת שיניים|מברשת שיניים|חיתולים|מגבונים לתינוק|מזון לכלבים|מזון לחתולים|חול לחתולים',
  'Tomatoes|Cherry tomatoes|Cucumbers|Onions|Red onions|Green onions|Garlic|Carrots|Lettuce|Cabbage|Broccoli|Cauliflower|Spinach|Eggplant|Zucchini|Sweet potatoes|Potatoes|Avocado|Lemons|Bananas|Apples|Oranges|Grapes|Strawberries|Watermelon|Mango|Pears|Parsley|Cilantro|Dill|Mint|Mushrooms|Blueberries',
  'Bread|Sourdough bread|Whole wheat bread|Gluten-free bread|Pita|Tortillas|Baguette|Croissants|Milk|Lactose-free milk|Oat milk|Soy milk|Almond milk|Cheese|Cheddar|Cottage cheese|Yogurt|Greek yogurt|Cream|Butter|Mozzarella|Eggs',
  'Chicken breast|Chicken thighs|Ground beef|Salmon|Canned tuna|Rice|Brown rice|Basmati rice|Jasmine rice|Pasta|Gluten-free pasta|Couscous|Quinoa|Lentils|Chickpeas|Flour|Sugar|Salt|Black pepper|Olive oil|Extra virgin olive oil|Canola oil|Tahini|Tomato paste|Tomato sauce|Mustard|Mayonnaise|Ketchup|Soy sauce|Balsamic vinegar|Oats|Granola|Honey|Peanut butter|Jam',
  'אגוזי מלך|שקדים|פומלה|קלמנטינה|פלפל|נקניק|חומוס|מעדן|שווארמה|נייר מטבח|חומר לאסלה|מגבונים|מטרנה|סנפרוסט שעועית ירוקה|גבינת ראסטה|גבינת נפוליאון|מוצרלה בייבי|צהובה מגורדת|עלי לזניה|סויה',
  'Frozen peas|Frozen corn|Frozen vegetables|Ice cream|Frozen pizza|Potato chips|Dark chocolate|Cookies|Crackers|Popcorn|Sparkling water|Orange juice|Green tea|Coffee|Instant coffee|Coffee pods|Beer|Red wine|White wine|Dish soap|Dishwasher tablets|Laundry detergent|Toilet paper|Paper towels|Trash bags|Parchment paper|Shampoo|Body wash|Hand soap|Toothpaste|Toothbrush|Diapers|Baby wipes|Dog food|Cat food|Cat litter',
].flatMap(group => group.split('|')).map(name => ({ name, key: categoryKey(name) }));

export function catalogCompletions(query: string, known: ReadonlySet<string>, limit: number): string[] {
  const key = categoryKey(query);
  if (key.length < 2 || limit < 1) return [];
  const result: string[] = [];
  // Prefer a prefix of the complete name, then a prefix at a word boundary.
  // Keep familiar generic items before more specific variants within each tier.
  for (const prefix of [true, false]) for (const product of products) {
    if (product.key === key || known.has(product.key)) continue;
    const begins = product.key.startsWith(key);
    if (prefix ? !begins : begins || !product.key.includes(` ${key}`)) continue;
    result.push(product.name);
    if (result.length >= limit) return result;
  }
  return result;
}
