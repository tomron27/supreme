import { expect, test } from '@playwright/test';

test('expanded Hebrew dictionary separates diaper, baby food and pet supplies', async ({ page, isMobile }, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 390, height: 840 });
  await page.goto('/');
  const entry = page.getByRole('combobox', { name: 'שם פריט' });
  for (const [name, category] of [
    ['חיתולים מידה 4+', 'care'], ['חיתולים לכלבים', 'pets'],
    ['תמ״ל שלב 2', 'baby'], ['עגבניות מגי 500 גר׳', 'produce'],
    ['מגבונים', 'unknown'],
  ]) {
    await entry.fill(name);
    await entry.press('Enter');
    const row = page.getByRole('button', { name: `עריכת ${name}`, exact: true });
    await expect(row.locator('.item-category-icon svg')).toHaveAttribute('data-category',category);
  }
  await page.getByRole('button', { name: /^(פעולות רשימה|List actions)$/ }).click();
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
  for (const [name,category] of [[recipient,'care'],['חיתולים לכלבים','pets'],['עגבנוית שרי','produce'],['חיתולים למחסן','unknown']]) {
    await entry.fill(name);await entry.press('Enter');
    const row = page.getByRole('button',{name:`עריכת ${name}`,exact:true});
    await expect(row.locator('.item-category-icon svg')).toHaveAttribute('data-category',category);
  }
  await page.getByRole('button',{name:'פעולות רשימה',exact:true}).click();
  await page.getByRole('button',{name:'קטגוריות',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'קטגוריות',exact:true});
  const name = dialog.getByLabel('שם הפריט',{exact:true});
  const result = dialog.locator('.category-result');
  await name.fill('חיתולים למחסן');
  await expect(result).toHaveAttribute('data-source','unknown');
  await name.fill('חיתולים לכלבים');
  await expect(result).toHaveAttribute('data-source','base');
  await expect(result).toContainText('חיות מחמד');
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
