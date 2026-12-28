<p align="center">
  <img src="docs/images/supreme-banner.svg" width="100%" alt="Supreme">
</p>

<h1 align="center">Supreme</h1>

<p align="center" lang="he" dir="rtl"><strong>רשימת קניות לאנשים וסוכנים</strong></p>
<p align="center" lang="en" dir="ltr"><strong>The shopping list your agent can actually use.</strong></p>

<p dir="rtl">רשימה אחת לבית, מההוספה במטבח ועד הסימון בסופר. סוּפְּרִים מסדרת את המוצרים לפי קטגוריות, זוכר מה כבר נקנה, ומאפשר להמשיך לעבוד גם כשהקליטה נעלמת באמצע הקנייה.</p>

<p dir="rtl"><a href="https://supreme-list-staging.vercel.app/">פתיחת סוּפְּרִים</a> · הגישה לרשימות בהזמנה בלבד. אפשר לנסות את הדמו המקומי בלי חשבון.</p>

<p align="center">
  <img src="docs/images/list-desktop-en.webp" width="860" alt="Supreme desktop in English: shopping list by category, quantity labels, notes, and Bought history">
</p>

<h2 dir="rtl">מה אפשר לעשות</h2>

<ul dir="rtl">
  <li><strong>לקנות לפי מחלקות.</strong> הרשימה נפתחת בתצוגת קטגוריות. ליד כל פריט מופיע האייקון שלו, ואפשר לסנן למחלקה אחת, למיין לפי א״ב או לחזור לסדר הידני. לחיצה ארוכה גוררת פריט; בתצוגת קטגוריות הגרירה נשארת בתוך הקטגוריה.</li>
  <li><strong>לעדכן פריט במקום.</strong> לחיצה על השורה פותחת עריכה של השם, הכמות, היחידה וההערה. אפשר להזין כמות ביחידות או משקל בקילוגרמים, גם במשקל חלקי. שיוך אוטומטי לפי שם הפריט חוסך עבודה, ואפשר להחליף אותו בשיוך אישי שלא משנה את התצוגה של שאר חברי הרשימה.</li>
  <li><strong>לסמן מה נקנה ולהחזיר לקנייה.</strong> סימון הפריט מעביר אותו ל״נקנה״. ההיסטוריה מוצגת מהחדש לישן. לחיצה על הפלוס מחזירה את הפריט עם הכמות וההערה האחרונות, למיקום הקודם שלו בסדר הידני כשאפשר. כששם דומה כבר קיים, סוּפְּרִים מתריעה ולא מאחד פריטים על דעת עצמו.</li>
  <li><strong>לשתף רשימה, לא את כל החשבון.</strong> אפשר לנהל כמה רשימות, למשל לבית ולסוף השבוע, ולהזמין אנשים לרשימה מסוימת. משתמשים מורשים רואים שינויים כשיש חיבור. בלי קליטה אפשר להמשיך לעבוד ברשימה שכבר נפתחה במכשיר, והעדכונים ממתינים לסנכרון.</li>
  <li><strong>להוציא עותק כשצריך.</strong> ייצוא מציג תצוגה מקדימה שאפשר להעתיק, להוריד כטקסט או להדפיס. הפריטים שכבר נקנו לא נכללים כברירת מחדל, ושום דבר לא נשלח אוטומטית.</li>
</ul>

<h2 dir="rtl">רשימה אחת, גם לכם וגם לעוזרים דיגיטליים</h2>

<p dir="rtl">קישור שיתוף מיועד לאדם: קישור אחד, לשימוש חד-פעמי, וההרשאה שנבחרה קובעת מה אפשר לעשות ברשימה. עוזר דיגיטלי מתחבר בדרך אחרת, דרך MCP עם התחברות OAuth, ומקבל גישה לרשימה אחת בלבד. גם הוא רואה מה חסר, ולפי ההרשאה שנתתם לו מוסיף פריטים, מעדכן כמויות והערות ומסמן מה נקנה. בקנייה אונליין הוא יכול להיעזר ברשימה כדי למלא סל באתר הסופר. ההזמנה עצמה לא מתבצעת בסוּפְּרִים. <a href="docs/mcp.md">איך מחברים עוזר לרשימה?</a></p>

<h2>MCP server</h2>

<p>Agents work only through the Model Context Protocol, at <code>POST /api/mcp</code>. A person copies the address from the list's share popup under "Connect an agent" and the client signs in with OAuth; the tools cover reading the list, adding an item with its exact product in the note, editing it, marking it bought and importing several items at once. Accounts, lists, invitations and keys stay in the app, every call is scoped to the one list the key belongs to, and disconnecting an agent in the share popup ends it. The older agent REST API is closed and answers <code>410 Gone</code>. See <a href="docs/mcp.md">docs/mcp.md</a>.</p>

<h2 dir="rtl">אותו ממשק, במכולת ועל המחשב</h2>

<p dir="rtl">המסך הראשי שם את הרשימה במרכז: שורות קומפקטיות, כפתורי סימון נפרדים מעריכה ואייקונים שאפשר לסרוק במבט. עריכת פריט נשארת בתוך הרשימה. בעברית הממשק מימין לשמאל; באנגלית הוא משמאל לימין. המעבר בין השפות לא משנה את שמות הפריטים.</p>

<p align="center">
  <img src="docs/images/list-mobile-he.webp" width="255" alt="רשימת קניות בנייד: קטגוריות, יחידות, משקל והיסטוריית קנייה">
  <img src="docs/images/list-editor-he.webp" width="255" alt="עריכת פריט בנייד: כמות, יחידות או קילוגרמים, הערה וקטגוריה אישית">
  <img src="docs/images/list-export-he.webp" width="255" alt="תצוגה מקדימה של ייצוא בנייד, עם אפשרות להעתקה, הורדה או הדפסה">
</p>

<p dir="rtl"><sub>צילומים מהגרסה המותקנת של סוּפְּרִים, עם נתוני הדגמה בלבד.</sub></p>

<h2 dir="rtl">הרצה מקומית</h2>

<p dir="rtl">נדרש Node.js בגרסה 22.12 ומעלה מסדרת 22, או 24 ומעלה. הדמו רץ בדפדפן בלי חשבון ובלי Supabase. שינויים בדמו נשמרים בדפדפן המקומי.</p>

```sh
npm ci
npm run dev
```

<h3 dir="rtl">בדיקות ובנייה</h3>

```sh
npx playwright install chromium
npm test
npm run test:db
npm run build
```

<p dir="rtl">בדיקות Playwright רצות ב-Chromium בדסקטופ ובדימוי של Android, כולל תרחישי שיתוף וסנכרון עם שירות בדיקה. בדיקות מסד הנתונים מריצות את המיגרציות ב-Postgres מקומי דרך PGlite. לבניית גרסה מחוברת, השתמשו ב-<code>npm run build:staging</code> לפי מדריך הפריסה.</p>

<h2 dir="rtl">מבנה הפרויקט ותיעוד</h2>

<ul dir="rtl">
  <li><a href="src/">הממשק</a>: React, TypeScript ו-Vite. כאן נמצאים מסך הקניות, הסידור לפי קטגוריות, התמיכה בעברית ובאנגלית והתור המקומי לסנכרון.</li>
  <li><a href="supabase/migrations/">מסד הנתונים</a>: מיגרציות PostgreSQL לרשימות, הרשאות, הזמנות ופעולות סנכרון. <a href="scripts/pwa.mjs">ה-service worker</a> שומר את קובצי הממשק לשימוש חוזר בלי קליטה.</li>
  <li><a href="docs/staging.md">מדריך פריסה</a>: הגדרת Supabase ו-Vercel, כניסה באמצעות Google, הרשאות הזמנה ובדיקות לפני פתיחת הגישה.</li>
  <li><a href="docs/mcp.md">חיבור סוכנים דרך MCP</a>: נקודת קצה אחת עם התחברות OAuth, הרשאה לרשימה אחת, וניתוק מחלון השיתוף.</li>
  <li><a href="REVIEW.md">מדריך בדיקה</a>: מה כדאי לבדוק ואיך מריצים את הבדיקות בלי נתונים אמיתיים, למי שבודק את האפליקציה מבחוץ.</li>
</ul>

<p dir="rtl">המאגר פתוח לקריאה. אל תעלו אליו נתוני קנייה אמיתיים, קישורי הזמנה, פרטי חשבון, מפתחות או קובצי אבחון.</p>

<h2 dir="rtl">גרסאות ועדכונים</h2>

<p dir="rtl">בכל טקסט בעברית כותבים את שם האפליקציה בדיוק כך: <strong>סוּפְּרִים</strong>. באנגלית השם נשאר Supreme. לא משנים שמות של רשימות או פריטים שהמשתמשים הזינו.</p>

<p dir="rtl">מספר הגרסה שמופיע בתפריט ⋯ ובמסך הכניסה הוא מספר הגרסה הרשמית האחרונה. אפשר לפרוס תיקונים לבדיקה בלי לשנות אותו: רושמים את השינויים תחת <code>Unreleased</code> ב-<a href="CHANGELOG.md">יומן השינויים</a> ומזהים את הפריסה לפי הקומיט שלה. לא משנים מספרים או תגיות שכבר פורסמו.</p>

<p dir="rtl">מאגדים תיקונים לגרסת <code>patch</code> (למשל 0.4.6), מוציאים <code>minor</code> לפיצ'ר משמעותי (למשל 0.5.0), ושומרים את 1.0 להשקה. רק כשמוציאים גרסה ממוספרת, מריצים את הפקודות הבאות (מחליפים את סוג הגרסה ואת תג הגרסה הקודמת לפי הצורך), ובודקים את הבנייה. שומרים יחד את <code>package.json</code>, <code>package-lock.json</code> ו-<code>CHANGELOG.md</code>, ומתייגים את הקומיט עם <code>vX.Y.Z</code> אחרי אימות הפריסה.</p>

```sh
npm run release -- minor
npm run release:check -- vX.Y.Z
```
