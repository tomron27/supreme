import { expect, test } from '@playwright/test';

test('expanded Hebrew dictionary separates diaper, baby food and pet supplies', async ({ page, isMobile }, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 840 });
  await page.goto('/');
  const entry = page.getByRole('combobox', { name: 'שם פריט' });
  for (const [name, category] of [
    ['חיתולים מידה 4+', 'care'], ['חיתולים לכלבים', 'care'],
    ['תמ״ל שלב 2', 'baby'], ['עגבניות מגי 500 גר׳', 'produce'],
    ['מגבונים', 'unknown'],
  ]) {
    await entry.fill(name);
    await entry.press('Enter');
    const row = page.getByRole('button', { name: `עריכת ${name}`, exact: true });
    await expect(row.locator('.item-category-icon svg')).toHaveAttribute('data-category',category);
  }
  await page.getByRole('button', { name: /^(אפשרויות נוספות|More options)$/ }).click();
  await page.getByRole('button', { name: 'קטגוריות',exact:true }).click();
  const dialog=page.getByRole('dialog',{ name:'קטגוריות',exact:true });
  const name=dialog.getByLabel('שם הפריט',{ exact:true });
  await name.fill('חיתולים מידה 4+');
  await expect(dialog.locator('[data-source=base]')).toContainText('טיפוח והיגיינה');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath('diaper-category.png'), animations:'disabled' });
  await dialog.getByLabel('קטגוריה אישית',{exact:true}).selectOption('baby');
  await dialog.getByRole('button',{name:'שמירת שיוך אישי',exact:true}).click();
  await expect(dialog.locator('[data-source=personal]')).toContainText('תינוקות');
  await dialog.getByRole('button',{name:'הסרת שיוך אישי',exact:true}).click();
  await expect(dialog.locator('[data-source=base]')).toContainText('טיפוח והיגיינה');
});

test('flexible Hebrew categories show their source and respect personal overrides', async ({ page, isMobile }, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 840 });
  await page.goto('/');
  const entry = page.getByRole('combobox', { name: 'שם פריט' });
  const recipient = 'חיתולים לתמר';
  for (const [name,category] of [[recipient,'care'],['חיתולים לכלבים','care'],['עגבנוית שרי','produce'],['חיתולים למחסן','care']]) {
    await entry.fill(name);await entry.press('Enter');
    const row = page.getByRole('button',{name:`עריכת ${name}`,exact:true});
    await expect(row.locator('.item-category-icon svg')).toHaveAttribute('data-category',category);
  }
  await page.getByRole('button',{name:'אפשרויות נוספות',exact:true}).click();
  await page.getByRole('button',{name:'קטגוריות',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'קטגוריות',exact:true});
  const name = dialog.getByLabel('שם הפריט',{exact:true});
  const result = dialog.locator('.category-result');
  await name.fill('חיתולים למחסן');
  await expect(result).toHaveAttribute('data-source','flexible');
  await name.fill('חיתולים לכלבים');
  await expect(result).toHaveAttribute('data-source','base');
  await expect(result).toContainText('טיפוח והיגיינה');
  await name.fill('עגבנוית שרי');
  await expect(result).toHaveAttribute('data-source','flexible');
  await expect(result).toContainText('פירות וירקות');
  await page.evaluate(() => document.fonts.ready);
  if (isMobile) await page.screenshot({path:testInfo.outputPath('fuzzy-typo-390.png'),animations:'disabled'});
  await name.fill(recipient);
  await expect(result).toHaveAttribute('data-source','flexible');
  await expect(result).toContainText('טיפוח והיגיינה');
  await page.screenshot({path:testInfo.outputPath('fuzzy-recipient.png'),animations:'disabled'});
  const pick = dialog.getByLabel('קטגוריה אישית',{exact:true});
  await pick.selectOption('unknown');
  await dialog.getByRole('button',{name:'שמירת שיוך אישי',exact:true}).click();
  await expect(result).toHaveAttribute('data-source','personal');
  await expect(result).toContainText('ללא קטגוריה');
  await dialog.getByRole('button',{name:'הסרת שיוך אישי',exact:true}).click();
  await expect(result).toHaveAttribute('data-source','flexible');
});

test('inline category can be added, canceled, changed and restored to automatic', async ({page,isMobile},testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:840});
  await page.goto('/');
  const item = 'ערכה מסתורית';
  const row = page.getByRole('button',{name:`עריכת ${item}`,exact:true});
  const entry = page.getByRole('combobox',{name:'שם פריט',exact:true});
  await entry.fill(item);await entry.press('Enter');
  const storedList = await page.evaluate(name => {
    const key = 'sofrim:list:v1';
    const list = JSON.parse(localStorage.getItem(key)!);
    list.active.find((row: {name:string}) => row.name === name).note = '  הערה שנשמרה בעבר  ';
    const original = JSON.stringify(list);
    localStorage.setItem(key, original);
    return original;
  }, item);
  await page.reload();
  const icon = row.locator('.item-category-icon svg');
  await expect(icon).toHaveAttribute('data-category','unknown');
  const form = page.getByRole('form',{name:`עריכת ${item}`,exact:true});
  const pick = form.getByRole('combobox',{name:'קטגוריה',exact:true});
  const save = form.getByRole('button',{name:'שמירה',exact:true});
  await row.click();
  await expect(pick).toHaveValue('automatic');
  await pick.selectOption('cleaning');
  await expect(icon).toHaveAttribute('data-category','unknown');
  await page.getByRole('button',{name:'חזרה',exact:true}).click();
  await row.click();
  await expect(pick).toHaveValue('automatic');
  await pick.selectOption('cleaning');
  await page.evaluate(() => document.fonts.ready);
  await form.scrollIntoViewIfNeeded();
  await pick.focus();
  await page.screenshot({path:testInfo.outputPath('inline-category-preview.png'),animations:'disabled'});
  await save.click();
  await expect(icon).toHaveAttribute('data-category','cleaning');
  expect(await page.evaluate(() => localStorage.getItem('sofrim:list:v1'))).toBe(storedList);
  await page.screenshot({path:testInfo.outputPath('inline-category-saved.png'),animations:'disabled'});
  await page.reload();
  await expect(icon).toHaveAttribute('data-category','cleaning');
  await row.click();
  await expect(pick).toHaveValue('cleaning');
  await expect(form.getByRole('button',{name:'מחיקה',exact:true})).toBeVisible();
  await pick.selectOption('care');
  const name = form.getByLabel('שם הפריט',{exact:true});
  await name.fill('שם אחר');
  await expect(save).toBeDisabled();
  await name.fill(item);
  await form.getByLabel('הערה',{exact:true}).fill('הערה מעודכנת');
  await save.click();
  await expect(icon).toHaveAttribute('data-category','care');
  await expect(row).toContainText('הערה מעודכנת');
  await page.getByRole('button',{name:`סימון ${item} כנקנה`,exact:true}).click();
  await row.click();
  await expect(pick).toHaveValue('care');
  await pick.selectOption('automatic');
  await save.click();
  await expect(icon).toHaveAttribute('data-category','unknown');
  await page.reload();
  await expect(icon).toHaveAttribute('data-category','unknown');
});

test('packaging words reclassify already saved items without changing the list', async ({page,isMobile},testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:850});
  const examples = [
    ['גזר ארוז','produce'], ['גבינה ארוזה','dairy'], ['עוגיות ארוזות','snacks'],
    ['אפונה קפואה','frozen'], ['גזר קפוא','produce'], ['טונה בשימורים','pantry'],
  ];
  const key = 'sofrim:list:v1';
  const stored = JSON.stringify({active:examples.map(([name],i)=>({name,quantity:1,note:i===0?'הערת דוגמה':''})),history:[]});
  await page.addInitScript(({key,stored})=>{if (!localStorage.getItem(key)) localStorage.setItem(key,stored);},{key,stored});
  await page.goto('/');
  const edit = (name:string) => page.getByRole('button',{name:`עריכת ${name}`,exact:true});
  const check = async () => {
    for (const [name,category] of examples) await expect(edit(name).locator('svg[data-category]')).toHaveAttribute('data-category',category);
    await expect(edit(examples[0][0])).toContainText('הערת דוגמה');
    expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(stored);
  };
  await check();
  await page.reload();await check();
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:testInfo.outputPath('packaged-list.png'),animations:'disabled'});
  await edit('גזר ארוז').click();
  const picker = page.getByRole('combobox',{name:'קטגוריה',exact:true});
  await expect(picker.locator('option:checked')).toHaveText('אוטומטי (פירות וירקות)');
  if(isMobile) await page.screenshot({path:testInfo.outputPath('packaged-carrot.png'),animations:'disabled'});
  await page.getByRole('button',{name:'חזרה',exact:true}).click();
  await edit('גבינה ארוזה').click();
  await expect(picker.locator('option:checked')).toHaveText('אוטומטי (חלב, גבינות וביצים)');
  if(isMobile) await page.screenshot({path:testInfo.outputPath('packaged-cheese.png'),animations:'disabled'});
  await page.getByRole('button',{name:'חזרה',exact:true}).click();
  await check();
});
