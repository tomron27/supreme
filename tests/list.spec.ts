import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const entry = (page: Page) => page.getByRole('combobox', { name: 'שם פריט' });
const row = (page: Page, label: string) => page.getByRole('listitem', { name: label, exact: true });
const editTarget = (page: Page, item: string) => page.getByRole('button', { name: `עריכת ${item}`, exact: true });
const topMenu = (page: Page) => page.getByRole('button', { name: /^(אפשרויות נוספות|More options)$/ });
const sortMenu = (page: Page) => page.getByRole('button', { name: 'מיון', exact: true });
async function useManualOrder(page: Page) {
  await sortMenu(page).click();
  await page.getByRole('button',{name:'לפי הסדר הידני',exact:true}).click();
}
async function edit(page: Page, item: string) { await editTarget(page, item).click(); }


async function hasNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test('same exact name routes to current row, variants remain distinct', async ({ page, isMobile }) => {
  await page.goto('/');
  expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
  await entry(page).fill('  חלב  ');
  const existing = page.getByRole('option', { name: /חלב כבר ברשימה · כמות 2/ });
  await expect(existing).toBeVisible();
  if (isMobile) await existing.tap();
  else await existing.click();
  await expect(row(page, 'חלב, כמות 2')).toBeFocused();
  await expect(editTarget(page, 'חלב')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('list', { name: 'פריטים לקנייה' }).getByRole('listitem')).toHaveCount(4);
  for (const name of ['חלב ללא לקטוז', 'חלב שיבולת שועל']) {
    await entry(page).fill(name);
    await entry(page).press('Enter');
    await expect(row(page, `${name}, כמות 1`)).toBeVisible();
  }
  await entry(page).fill('חלב');
  await expect(page.getByRole('option', { name: /כבר ברשימה/ })).toHaveCount(3);
  await page.getByRole('button', { name: 'מעבר לפריט' }).click();
  await expect(row(page, 'חלב, כמות 2')).toBeFocused();
  await expect(page.getByRole('list', { name: 'פריטים לקנייה' }).getByRole('listitem')).toHaveCount(6);
});

test('restoring with keyboard copies the last saved quantity and note', async ({ page }) => {
  await page.goto('/');
  await entry(page).fill('בננ');
  await entry(page).press('ArrowDown');
  await expect(page.getByRole('option', { name: /בננות נקנה בעבר/ })).toHaveAttribute('aria-selected', 'true');
  await entry(page).press('Enter');
  await expect(row(page, 'בננות, כמות 5')).toContainText('לא בשלות מדי');
  await edit(page, 'בננות');
  await expect(page.getByLabel('כמות', { exact: true })).toHaveValue('5');
  await expect(page.getByLabel('הערה', { exact: true })).toHaveValue('לא בשלות מדי');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(editTarget(page, 'בננות')).toBeFocused();
  await page.reload();
  await expect(row(page, 'בננות, כמות 5')).toContainText('לא בשלות מדי');
  await expect(page.getByRole('list', { name: 'פריטים שאפשר להחזיר' })).not.toContainText('בננות');
});

test('buy silently moves to history; restoring uses the newest quantity and note, including a blank note', async ({ page }) => {
  await page.goto('/');
  const buyMilk = page.getByRole('button', { name: 'סימון חלב כנקנה' });
  const restoreMilk = page.getByRole('button', { name: 'החזרת חלב לרשימה' });
  await buyMilk.click();
  await expect(row(page, 'חלב, כמות 2')).toHaveCount(0);
  await expect(restoreMilk).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.locator('.sr-only[role=status]')).toContainText('סומן כנקנה');
  await restoreMilk.click();
  await expect(row(page, 'חלב, כמות 2')).toContainText('3% שומן');
  await edit(page, 'חלב');
  await page.getByLabel('כמות', { exact: true }).fill('4');
  await page.getByLabel('הערה', { exact: true }).fill('פתוח רק אם במבצע');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await buyMilk.click();
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.reload();
  await restoreMilk.click();
  await expect(row(page, 'חלב, כמות 4')).toContainText('פתוח רק אם במבצע');
  await edit(page, 'חלב');
  await page.getByLabel('הערה', { exact: true }).clear();
  await page.getByRole('button', { name: 'שמירה' }).click();
  await buyMilk.click();
  await restoreMilk.click();
  await expect(row(page, 'חלב, כמות 4').locator('.item-note')).toHaveCount(0);
});

test('purchase history expands and collapses with the same icon-only header button', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 780 });
  await page.goto('/');
  const history = page.getByRole('region', { name: 'נקנה', exact: true });
  const toggle = history.getByRole('button', { name: 'פתיחת היסטוריית קניות', exact: true });
  const collapse = history.getByRole('button', { name: 'סגירת היסטוריית קניות', exact: true });
  const items = history.getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(toggle).toHaveCount(0);
  for (const name of ['חלב', 'פסטה', 'עגבניות שרי']) {
    await page.getByRole('button', { name: `סימון ${name} כנקנה`, exact: true }).click();
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('aria-controls', 'history-items');
  await expect(toggle).toHaveText('');
  await expect(toggle.locator('svg')).toHaveCSS('transform', 'none');
  const collapsedBox = (await toggle.boundingBox())!;
  expect(collapsedBox.width).toBeGreaterThanOrEqual(44);
  expect(collapsedBox.height).toBeGreaterThanOrEqual(44);
  expect(collapsedBox.y + collapsedBox.height).toBeLessThan((await items.first().boundingBox())!.y);
  await toggle.focus();
  await toggle.press('Space');
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(collapse).toBeFocused();
  await expect(collapse).toHaveText('');
  await expect(collapse.locator('svg')).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)');
  await expect(items).toHaveCount(6);
  await expect(history.getByRole('button', { name: /היסטוריית קניות/ })).toHaveCount(1);
  await collapse.press('Enter');
  await expect(toggle).toBeFocused();
  await expect(items).toHaveCount(3);
  await hasNoOverflow(page);
});

test('a saved edit for a previously purchased item survives removing it without recording a purchase', async ({ page }) => {
  await page.goto('/');
  const restore = page.getByRole('button', { name: 'החזרת בננות לרשימה' });
  await restore.click();
  await edit(page, 'בננות');
  await page.getByLabel('כמות', { exact: true }).fill('4');
  await page.getByLabel('הערה', { exact: true }).fill('הערה אחרונה');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await page.getByRole('button', { name: 'הסר בננות', exact: true }).click();
  await page.reload();
  await restore.click();
  await expect(row(page, 'בננות, כמות 4')).toContainText('הערה אחרונה');
});

test('cancel edits; revise quantity and note; remove without recording purchase', async ({ page }) => {
  await page.goto('/');
  await edit(page, 'פסטה');
  await page.getByRole('button', { name: 'הגדלת כמות' }).click();
  await page.getByLabel('הערה', { exact: true }).fill('רק במבצע');
  await page.getByRole('button', { name: 'חזרה', exact:true }).click();
  await expect(row(page, 'פסטה, כמות 1')).not.toContainText('רק במבצע');
  await edit(page, 'פסטה');
  await page.getByLabel('כמות', { exact: true }).fill('0');
  await expect(page.getByRole('button', { name: 'שמירה' })).toBeDisabled();
  await page.getByLabel('כמות', { exact: true }).fill('3');
  await page.getByLabel('הערה', { exact: true }).fill('רק במבצע');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(row(page, 'פסטה, כמות 3')).toContainText('רק במבצע');
  await page.getByRole('button', { name: 'הסר פסטה', exact: true }).click();
  await expect(row(page, 'פסטה, כמות 3')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'החזרת פסטה לרשימה' })).toHaveCount(0);
  await page.locator('.toast').getByRole('button', { name: 'ביטול', exact:true }).click();
  await expect(row(page, 'פסטה, כמות 3')).toContainText('רק במבצע');
});

test('320px layout wraps long inputs and controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 830 });
  await page.goto('/');
  const name = 'ע'.repeat(80);
  await entry(page).fill(name);
  await hasNoOverflow(page);
  await entry(page).press('Enter');
  await edit(page, name);
  const stepper = (await page.locator('.stepper').boundingBox())!;
  const noteField = (await page.locator('.note-field').boundingBox())!;
  expect(noteField.y).toBeGreaterThanOrEqual(stepper.y + stepper.height);
  await page.getByLabel('הערה', { exact: true }).fill('M'.repeat(160));
  await hasNoOverflow(page);
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(row(page, `${name}, כמות 1`)).toContainText('M'.repeat(160));
  await hasNoOverflow(page);
});

test('item editor keeps a separate mobile note row and a fixed-size quantity box', async ({ page, isMobile }, testInfo) => {
  await page.setViewportSize({width:isMobile ? 390 : 1280,height:900});
  await page.goto('/');
  await edit(page, 'פסטה');
  const stepper = page.locator('.stepper');
  const unitToggle = page.locator('.unit-toggle');
  const note = page.getByLabel('הערה',{exact:true});
  const initial = (await stepper.boundingBox())!;
  const units = (await unitToggle.boundingBox())!;
  if (isMobile) {
    const noteBox = (await note.boundingBox())!;
    const nameBox = (await page.locator('.editor').getByLabel('שם הפריט',{exact:true}).boundingBox())!;
    expect(noteBox.y).toBeGreaterThanOrEqual(Math.max(initial.y+initial.height,units.y+units.height));
    expect(noteBox.width).toBeCloseTo(nameBox.width,0);
  }
  await unitToggle.getByRole('button').last().click();
  await page.getByLabel('כמות',{exact:true}).fill('12.345');
  await expect(page.getByLabel('כמות',{exact:true})).toHaveValue('12.345');
  expect(await stepper.boundingBox()).toEqual(initial);
  expect(await unitToggle.boundingBox()).toEqual(units);
  await hasNoOverflow(page);
  await page.locator('.editor').screenshot({path:testInfo.outputPath(`fixed-editor-${isMobile?'android':'desktop'}.png`)});
  await unitToggle.getByRole('button').first().click();
  const finalBox = (await stepper.boundingBox())!;
  expect([finalBox.width,finalBox.height]).toEqual([initial.width,initial.height]);
});

test('production cache reloads offline, retains locally saved data and has declared icons', async ({ page, context, request }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  await expect(page.locator('link[rel=apple-touch-icon]')).toHaveAttribute('sizes','180x180');
  const apple = await request.get('/apple-touch-icon.png');
  expect(apple.ok()).toBeTruthy();
  const applePng = await apple.body();
  expect([applePng.readUInt32BE(16),applePng.readUInt32BE(20)]).toEqual([180,180]);
  expect(manifest.display).toBe('standalone');
  for (const icon of manifest.icons) {
    const response = await request.get(`/${icon.src}`);
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toContain('image/png');
    const png = await response.body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
  }
  await entry(page).fill('טחינה');
  await entry(page).press('Enter');
  await expect(row(page, 'טחינה, כמות 1')).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(row(page, 'טחינה, כמות 1')).toBeVisible();
  await page.getByRole('button', { name: 'סימון טחינה כנקנה' }).click();
  await expect(page.getByRole('button', { name: 'החזרת טחינה לרשימה' })).toBeVisible();
});

test('Hebrew layout mirrors the interface without reversing the mark, quantity or mixed input', async ({ page }) => {
  const x = async (selector: string) => (await page.locator(selector).first().boundingBox())!.x;
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'he');
  await expect(page.locator('.brand-wordmark')).toHaveText('SUPREME');
  await expect(page.locator('.brand-wordmark')).toHaveCSS('direction', 'ltr');
  expect(await x('.brand-icon')).toBeGreaterThan(await x('.brand-wordmark'));
  expect(await x('.brand-wordmark')).toBeGreaterThan(await x('.compact-top-menu'));
  await expect(page.locator('.hero')).toHaveCount(0);
  expect(await x('.shopping')).toBe(await x('.history'));
  const y = async (selector: string) => (await page.locator(selector).first().boundingBox())!.y;
  expect(await y('.history')).toBeGreaterThan(await y('.shopping'));
  expect(await page.locator('.stage-label').count()).toBe(0);
  expect(await x('.add-input')).toBeGreaterThan(await x('.add-button'));
  const milk = row(page, 'חלב, כמות 2');
  const milkX = async (selector: string) => (await milk.locator(selector).boundingBox())!.x;
  expect(await milkX('.check-button')).toBeGreaterThan(await milkX('.item-text'));
  expect(await milkX('.item-text')).toBeGreaterThan(await milkX('.quantity'));
  expect(await milkX('.quantity')).toBeGreaterThan(await milkX('.item-remove'));
  expect(await x('.history-list bdi')).toBeLessThan(await x('.reuse'));
  expect(await x('.reuse')).toBe(await x('.check-button'));
  await expect(entry(page)).toHaveCSS('direction', 'rtl');

  await entry(page).fill('חלב');
  await expect(entry(page)).toHaveCSS('direction', 'rtl');
  expect(await x('.choice-icon')).toBeGreaterThan(await x('.choices bdi'));
  const name = 'Oatly חלב שיבולת שועל (1L)';
  await entry(page).fill(name);
  await expect(entry(page)).toHaveCSS('direction', 'ltr');
  await expect(page.getByRole('option').first().locator('bdi').first()).toHaveCSS('direction', 'ltr');
  await entry(page).press('Enter');

  await edit(page, name);
  expect(await x('.stepper')).toBeGreaterThan(await x('.note-field'));
  expect(await x('.stepper button:first-child')).toBeLessThan(await x('#edit-quantity'));
  expect(await x('#edit-quantity')).toBeLessThan(await x('.stepper button:last-child'));
  expect(await x('.edit-actions .primary')).toBeGreaterThan(await x('.edit-actions .edit-delete'));
  const qty = page.getByLabel('כמות', { exact: true });
  await qty.fill('12');
  const note = page.getByLabel('הערה', { exact: true });
  await expect(note).toHaveCSS('direction', 'rtl');
  await note.fill('רק במבצע (Oatly 1L)');
  await expect(note).toHaveCSS('direction', 'rtl');
  await note.fill('Oatly (1L) רק במבצע');
  await expect(note).toHaveCSS('direction', 'ltr');
  await page.getByRole('button', { name: 'שמירה', exact: true }).click();
  const item = row(page, `${name}, כמות 12`);
  await expect(item.locator('.item-name')).toHaveCSS('direction', 'ltr');
  await expect(item.locator('.item-note')).toHaveCSS('direction', 'ltr');
  expect(await item.locator('.item-note').evaluate(el =>
    el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right)).toBeLessThan(1);
  const badge = item.locator('.quantity');
  await expect(badge).toHaveText('×12');
  await expect(badge).toHaveCSS('direction', 'ltr');
  const coordinates = await badge.evaluate(el => {
    const r = document.createRange();
    r.setStart(el.firstChild!, 0);
    r.setEnd(el.firstChild!, 1);
    const sign = r.getBoundingClientRect().x;
    r.setStart(el.lastChild!, 0);
    r.setEnd(el.lastChild!, 1);
    return { sign, number: r.getBoundingClientRect().x };
  });
  expect(coordinates.sign).toBeLessThan(coordinates.number);
  await item.locator('.check-button').click();
  await expect(page.locator('.toast')).toHaveCount(0);
  const pastItem = page.locator('.history-list bdi').getByText(name, { exact: true });
  await expect(pastItem).toBeVisible();
  await expect(pastItem).toHaveCSS('direction', 'ltr');
  await hasNoOverflow(page);
});

test('English is left-to-right, survives an offline reload and preserves mixed-language list data', async ({ page, context, request }) => {
  const html = page.locator('html');
  const x = async (selector: string) => (await page.locator(selector).first().boundingBox())!.x;
  await page.goto('/');
  await expect(html).toHaveAttribute('lang', 'he');
  await expect(html).toHaveAttribute('dir', 'rtl');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  await expect(page.locator('link[rel=apple-touch-icon]')).toHaveAttribute('sizes','180x180');
  const apple = await request.get('/apple-touch-icon.png');
  expect(apple.ok()).toBeTruthy();
  const applePng = await apple.body();
  expect([applePng.readUInt32BE(16),applePng.readUInt32BE(20)]).toEqual([180,180]);
  expect(manifest).toMatchObject({ lang: 'he', dir: 'rtl', name: 'Supreme' });

  await topMenu(page).click();
  await page.getByRole('button', { name: 'Switch to English' }).click();
  await expect(html).toHaveAttribute('lang', 'en');
  await expect(html).toHaveAttribute('dir', 'ltr');
  await expect(page).toHaveTitle('Supreme · My shopping list');
  await expect(page.getByText('Your list is saved in this browser only.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Shopping list' })).toBeVisible();
  await topMenu(page).click();
  await expect(page.getByRole('button', { name: 'מעבר לעברית' })).toHaveAttribute('lang', 'he');
  await topMenu(page).click();
  expect(await x('.brand-icon')).toBeLessThan(await x('.brand-wordmark'));
  expect(await x('.check-button')).toBeLessThan(await x('.item-remove'));
  const desktop = page.viewportSize()!.width >= 760;
  expect(await x('.shopping')).toBe(await x('.history'));
  if (desktop) {
    const buy = (await page.locator('.shopping').boundingBox())!;
    const history = (await page.locator('.history').boundingBox())!;
    expect(buy.width).toBe(history.width);
    expect(history.y).toBeGreaterThanOrEqual(buy.y+buy.height);
  }
  await hasNoOverflow(page);

  const itemEntry = page.getByRole('combobox', { name: 'Item name' });
  await expect(itemEntry).toHaveCSS('direction', 'ltr');
  await itemEntry.fill('Milk');
  await expect(page.getByRole('option', { name: /Milk Already on the list · Quantity 2/ })).toBeVisible();
  await expect(page.locator('.add-button .forward-icon')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
  await itemEntry.press('Enter');
  await expect(row(page, 'Milk, Quantity 2')).toBeFocused();
  await itemEntry.fill('חלב שקדים');
  await expect(itemEntry).toHaveCSS('direction', 'rtl');
  await itemEntry.press('Enter');
  await expect(page.getByRole('status')).toHaveText('חלב שקדים was added to the list');
  await page.getByRole('button', { name: 'Edit חלב שקדים' }).click();
  await page.getByRole('group', { name: 'Unit' }).getByRole('button', { name: 'kg' }).click();
  await page.getByLabel('Quantity', { exact: true }).fill('1.25');
  await page.getByLabel('Note', { exact: true }).fill('רק אם יש במבצע');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const mixedRow = row(page, 'חלב שקדים, Quantity 1.25 kg');
  await expect(mixedRow.locator('.item-note')).toHaveCSS('direction', 'rtl');
  await expect(mixedRow.locator('.quantity')).toHaveText('1.25 kg');

  await context.setOffline(true);
  await page.reload();
  await expect(html).toHaveAttribute('dir', 'ltr');
  await expect(mixedRow).toContainText('רק אם יש במבצע');
  await topMenu(page).click();
  await page.getByRole('button', { name: 'מעבר לעברית' }).click();
  await expect(html).toHaveAttribute('dir', 'rtl');
  await expect(row(page, 'חלב שקדים, כמות 1.25 ק״ג')).toContainText('רק אם יש במבצע');
  await expect(row(page, 'Milk, כמות 2')).toBeVisible();
  await page.reload();
  await expect(html).toHaveAttribute('lang', 'he');
});

test('English editor, duplicate dialog, history and undo stay usable at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 830 });
  await page.goto('/');
  await topMenu(page).click();
  await page.getByRole('button', { name: 'Switch to English' }).click();
  await page.getByRole('button', { name: 'Restore Bananas to the list' }).click();
  await expect(row(page, 'Bananas, Quantity 5')).toContainText('Not too ripe');
  const editBananas = page.getByRole('button', { name: 'Edit Bananas' });
  await editBananas.click();
  await page.getByRole('form', { name: 'Edit Bananas' }).getByLabel('Item name', { exact: true }).fill('Milk');
  await expect(page.getByText('That name is already on the list.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await hasNoOverflow(page);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Mark Bananas as bought' }).click();
  await expect(page.getByRole('button', { name: 'Restore Bananas to the list' })).toBeVisible();
  const history = page.getByRole('region', { name: 'Bought', exact: true });
  await expect(history.getByRole('button', { name: 'Remove Bananas', exact: true })).toBeVisible();
  await history.getByRole('button', { name: 'Restore Bananas to the list' }).click();
  await page.getByRole('region', { name: 'To buy', exact: true }).getByRole('button', { name: 'Remove Bananas', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Bananas was removed from the list');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'Bananas, Quantity 5')).toBeVisible();
  await hasNoOverflow(page);
});

test('shopping rows are compact with full-size controls and wrap long names', async ({ page, isMobile }, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 840 });
  await page.goto('/');
  await useManualOrder(page);
  const list = page.locator('.active-list');
  await entry(page).fill('אורז');
  await entry(page).press('Enter');
  const simple = row(page, 'אורז, כמות 1');
  await expect(simple).toBeVisible();
  await expect.poll(async () => Math.round((await simple.boundingBox())!.height)).toBe(51); // New rows prepend, so the first row has no top border.
  for (const selector of ['.purchase-button', '.item-remove']) {
    const box = (await simple.locator(selector).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  const name = 'תפוחי עץ ירוקים פריכים לאפייה ולהכנת עוגה';
  await entry(page).fill(name);
  await entry(page).press('Enter');
  const long = row(page, `${name}, כמות 1`);
  await expect(long.locator('.item-name')).toHaveText(name);
  await edit(page, name);
  await page.getByLabel('הערה', { exact: true }).fill('לבחור פירות בגודל דומה');
  await page.getByRole('button', { name: 'שמירה', exact: true }).click();
  await expect(long.locator('.item-note')).toHaveText('לבחור פירות בגודל דומה');
  await hasNoOverflow(page);
  if (isMobile) {
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 840 });
      const typical = row(page, 'עגבניות שרי, כמות 1');
      await expect(typical.locator('.quantity')).toBeVisible();
      await expect(typical.locator('.quantity')).toHaveText('×1');
      await expect(row(page, 'חלב, כמות 2').locator('.quantity')).toBeVisible();
      const nameBox = (await typical.locator('.item-name').boundingBox())!;
      expect(nameBox.height).toBeLessThan(28);
      const noteBox = (await typical.locator('.item-note').boundingBox())!;
      expect(noteBox.height).toBeLessThan(25);
      const height = (await long.boundingBox())!.height;
      expect(height).toBeGreaterThan(48);
      expect(height).toBeLessThan(150);
      await hasNoOverflow(page);
      await list.screenshot({ path: testInfo.outputPath(`supreme-compact-mobile-${width}.png`) });
    }
  } else {
    await expect(simple.locator('.quantity')).toHaveText('×1');
    await list.screenshot({ path: testInfo.outputPath('supreme-compact-desktop.png') });
  }
});


test('alphabetical view keeps the manual order and frees space for names on mobile', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 830 });
  await page.goto('/');await useManualOrder(page);
  const items = page.locator('.active-list .item-name');
  const manual = page.getByRole('button', { name: 'לפי הסדר הידני' });
  const alpha = page.getByRole('button', { name: 'מיון לפי א-ב' });
  await editTarget(page,'פסטה').press('Alt+Home');
  const expected=['פסטה','עגבניות שרי','חלב','לחם מחמצת'];
  await expect(items).toHaveText(expected);
  await sortMenu(page).click();
  await alpha.click();
  await expect(sortMenu(page)).toBeFocused();
  await expect(sortMenu(page)).toContainText('א-ב');
  await expect(items).toHaveText(['חלב', 'לחם מחמצת', 'עגבניות שרי', 'פסטה']);
  await expect(page.locator('.sort-handle')).toHaveCount(0);
  await hasNoOverflow(page);
  const title = (await page.locator('#active-title').boundingBox())!;
  const tools = (await page.locator('.shopping-tools').boundingBox())!;
  const card = (await page.locator('.shopping').boundingBox())!;
  expect(tools.x - card.x).toBeLessThan(26);
  if (Math.abs(tools.y - title.y) < 20) expect(tools.x + tools.width).toBeLessThan(title.x);
  else expect(tools.y).toBeGreaterThan(title.y + title.height);
  await sortMenu(page).click();
  await expect(alpha).toHaveAttribute('aria-pressed', 'true');
  await manual.press('Enter');
  await expect(items).toHaveText(expected);
  await expect(page.locator('.sort-handle')).toHaveCount(0);
  await sortMenu(page).click();
  await alpha.click();
  await page.reload();
  await expect(items).toHaveText(['עגבניות שרי','לחם מחמצת','חלב','פסטה']);
  await useManualOrder(page);
  await expect(items).toHaveText(expected);
});

test('one uninterrupted touch holds and moves a row while a quick swipe still scrolls', async ({page,context,isMobile}) => {
  test.skip(!isMobile,'Exercises native touch events');
  await page.setViewportSize({width:320,height:480});await page.goto('/');await useManualOrder(page);
  const names=page.locator('.active-list .item-name');const original=await names.allTextContents();
  const cdp=await context.newCDPSession(page);
  const point=async(el:ReturnType<Page['locator']>,fraction=.5)=>{const r=(await el.boundingBox())!;return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height*fraction)};};
  const touch=(type:'touchStart'|'touchMove'|'touchEnd'|'touchCancel',p?:{x:number;y:number})=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:p?[p]:[]});
  try {
    const p=await point(names.nth(2));await touch('touchStart',p);await touch('touchMove',{...p,y:p.y-80});await touch('touchMove',{...p,y:p.y-160});await touch('touchEnd');
    await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(10);await expect(names).toHaveText(original);
    await page.setViewportSize({width:320,height:740});await page.evaluate(()=>scrollTo(0,0));
    await touch('touchStart',await point(names.first()));await expect(page.locator('.drag-ghost')).toHaveText(original[0]);await touch('touchEnd');
    await expect(page.locator('.drag-ghost,.editor')).toHaveCount(0);await expect(names).toHaveText(original);
    await touch('touchStart',await point(names.first()));await expect(page.locator('.drag-ghost')).toBeVisible();
    const target=await point(page.locator('.active-list .item').nth(2),.8);
    await touch('touchMove',{x:target.x,y:target.y-30});await touch('touchMove',target);
    await expect(page.locator('.drag-ghost')).toBeVisible();await expect(names).toHaveText(original);
    await touch('touchEnd');
    const revised=[original[1],original[2],original[0],original[3]];
    await expect(names).toHaveText(revised);await expect(page.locator('.drag-ghost,.editor,.sort-handle')).toHaveCount(0);
    await page.reload();await useManualOrder(page);await expect(names).toHaveText(revised);
    await names.first().tap();await expect(page.locator('.editor')).toBeVisible();
    await page.getByRole('button',{name:'חזרה',exact:true}).tap();
    await page.locator('.active-list .check-button').first().tap();await expect(names).toHaveText(revised.slice(1));
    await hasNoOverflow(page);
  } finally {await cdp.detach();}
});

test('export previews the current view, copies text, downloads a file and prints only the chosen items', async ({ page, context, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 830 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { window.print = () => document.documentElement.dataset.printCalled = 'yes'; });
  await page.goto('/');
  await sortMenu(page).click();
  await page.getByRole('button', { name: 'מיון לפי א-ב' }).click();
  await topMenu(page).click();
  const launcher = page.getByRole('button', { name: 'ייצוא רשימה', exact: true });
  await launcher.click();
  const dialog = page.getByRole('dialog', { name: 'ייצוא הרשימה' });
  const preview = dialog.getByLabel('תצוגת ייצוא');
  await expect(preview).toHaveValue(/חלב.*כמות: 2[\s\S]*3% שומן[\s\S]*לחם מחמצת/);
  expect(await preview.inputValue()).not.toContain('בננות');
  await dialog.getByLabel('לכלול גם מה שנקנה').check();
  await expect(preview).toHaveValue(/בננות.*כמות: 5[\s\S]*לא בשלות מדי/);
  const text = await preview.inputValue();
  await dialog.getByRole('button', { name: 'העתקה', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('הועתק.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'הורדה' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('supreme-list.txt');
  expect(await readFile((await file.path())!, 'utf8')).toBe(text + '\n');
  await dialog.getByRole('button', { name: 'הדפסה' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-print-called', 'yes');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.shopping-print')).toBeVisible();
  await expect(page.locator('.shopping-print')).toContainText('בננות');
  await expect(page.locator('.shopping')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await dialog.getByRole('button', { name: 'סגירה' }).click();
  await expect(topMenu(page)).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await hasNoOverflow(page);
});

test('local demo allows saving an exact bought name only after confirmation', async ({ page }) => {
  await page.goto('/');
  const history = page.getByRole('region', { name: 'נקנה', exact: true });
  await edit(page, 'פסטה');
  const editor = page.getByRole('form', { name: 'עריכת פסטה' });
  await editor.getByLabel('שם הפריט', { exact: true }).fill('בננות');
  const save = editor.getByRole('button', { name: 'שמירה', exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  const dialog = page.getByRole('dialog', { name: 'להחליף פריט שנקנה?' });
  await expect(dialog).toContainText('״בננות״ כבר ב״נקנה״. להחליף בפריט הזה?');
  await dialog.getByRole('button', { name: 'ביטול', exact: true }).click();
  await expect(history.getByRole('button', { name: 'החזרת בננות לרשימה' })).toBeVisible();
  await save.click();
  await dialog.getByRole('button', { name: 'החלפה', exact: true }).click();
  await expect(row(page, 'בננות, כמות 1')).toBeVisible();
  await page.reload();
  await expect(row(page, 'בננות, כמות 1')).toBeVisible();
  await expect(row(page, 'פסטה, כמות 1')).toHaveCount(0);
  const oldPurchase = await page.evaluate(() => JSON.parse(localStorage.getItem('sofrim:list:v1')!).history.some((item: { name: string }) => item.name === 'בננות'));
  expect(oldPurchase).toBe(false);
});

test('preview: newest on top and a restored item returns to its previous slot', async ({ page, isMobile }, testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:844});
  await page.goto('/');await useManualOrder(page);
  await page.evaluate(async () => { await document.fonts.ready; await document.querySelector<HTMLImageElement>('img.brand-icon')?.decode(); });
  const active = page.locator('.active-list .item-name');
  const history = page.locator('.history-list .item-name');
  const tap = (target: ReturnType<Page['locator']>) => isMobile ? target.tap() : target.click();
  const capture = (state: string) => page.screenshot({ path: testInfo.outputPath(`${state}-${isMobile?'touch':'desktop'}.png`), fullPage:true, animations:'disabled' });
  await expect(active).toHaveText(['עגבניות שרי','חלב','פסטה','לחם מחמצת']);
  await capture('01-before');
  await tap(page.getByRole('button',{name:'סימון חלב כנקנה',exact:true}));
  await expect(history.first()).toHaveText('חלב');
  await entry(page).fill('אבוקדו'); await entry(page).press('Enter');
  await expect(active).toHaveText(['אבוקדו','עגבניות שרי','פסטה','לחם מחמצת']);
  await capture('02-bought');
  await tap(page.getByRole('button',{name:'החזרת חלב לרשימה',exact:true}));
  const restored = ['אבוקדו','עגבניות שרי','חלב','פסטה','לחם מחמצת'];
  await expect(active).toHaveText(restored);
  await expect(row(page,'חלב, כמות 2')).toBeFocused();
  await expect(page.locator('.history-sort,.history .sort-handle,.history .reorder-done')).toHaveCount(0);
  await capture('03-restored');
  await page.reload();await useManualOrder(page);
  await expect(active).toHaveText(restored);
  await tap(page.getByRole('button',{name:'סימון פסטה כנקנה',exact:true}));
  await tap(page.getByRole('button',{name:'סימון חלב כנקנה',exact:true}));
  await expect(history).toHaveText(['חלב','פסטה','בננות']);
  await hasNoOverflow(page);
});

test('original Hebrew dictionary supports personal correction, new terms, inline icons and reset', async ({page,isMobile},testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:840});
  await page.goto('/');
  await useManualOrder(page);
  const take = (name:string) => page.screenshot({path:testInfo.outputPath(`${name}-${isMobile?'touch':'desktop'}.png`),fullPage:true,animations:'disabled'});
  const show = async () => {
    await topMenu(page).click();
    await page.getByRole('button',{name:'קטגוריות',exact:true}).click();
    return page.getByRole('dialog',{name:'קטגוריות',exact:true});
  };
  await entry(page).fill('טחינה');await entry(page).press('Enter');
  const names=page.locator('.active-list .item-name');
  const manual=await names.allTextContents();
  const icon=editTarget(page,'טחינה').locator('.item-category-icon svg');
  await expect(icon).toHaveAttribute('data-category','pantry');
  const dialog=await show();
  const item=dialog.getByLabel('שם הפריט',{exact:true});
  const pick=dialog.getByLabel('קטגוריה אישית',{exact:true});
  const save=dialog.getByRole('button',{name:'שמירת שיוך אישי',exact:true});
  await item.fill('  טְחִינָה ');
  await expect(dialog.locator('.category-result')).toContainText('מזווה ובישול');
  await expect(dialog.locator('[data-source=base]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await take('categories-default');
  await pick.selectOption('snacks');await save.click();
  await expect(dialog.locator('[data-source=personal]')).toContainText('חטיפים ומתוקים');
  await item.fill('הגרנולה של הבית');
  await expect(dialog.locator('[data-source=unknown]')).toContainText('ללא קטגוריה');
  await pick.selectOption('pantry');await save.click();
  await expect(dialog.locator('[data-source=personal]')).toContainText('מזווה ובישול');
  await item.fill('טחינה');
  await expect(dialog.locator('[data-source=personal]')).toContainText('חטיפים ומתוקים');
  await take('categories-personal');
  await dialog.getByRole('button',{name:'סגירה',exact:true}).click();
  await expect(icon).toHaveAttribute('data-category','snacks');
  await expect(names).toHaveText(manual);
  await page.reload();
  await useManualOrder(page);
  await expect(icon).toHaveAttribute('data-category','snacks');
  await expect(names).toHaveText(manual);
  await expect(page.locator('.active-list .item-category-icon')).toHaveCount(manual.length);
  await expect(page.locator('.history-list .item-category-icon')).toHaveCount(3);
  await expect(page.locator('.active-list > li:not(.item)')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'חטיפים ומתוקים',exact:true})).toHaveCount(0);
  await take('categories-inline');
  await show();await item.fill('טחינה');
  await expect(dialog.locator('[data-source=personal]')).toBeVisible();
  await dialog.getByRole('button',{name:'הסרת שיוך אישי',exact:true}).click();
  await expect(dialog.locator('[data-source=base]')).toContainText('מזווה ובישול');
  await item.fill('עגבניות שרי קטנות');await expect(dialog.locator('[data-source=base]')).toContainText('פירות וירקות');
  await item.fill('ברוקולי קפוא');await expect(dialog.locator('[data-source=base]')).toContainText('קפואים');
  await item.fill('קינוח של רוני');await expect(dialog.locator('[data-source=unknown]')).toContainText('ללא קטגוריה');
  await dialog.getByRole('button',{name:'סגירה',exact:true}).click();
  await expect(icon).toHaveAttribute('data-category','pantry');
  await expect(names).toHaveText(manual);
  await hasNoOverflow(page);
});

test('category sorting and filtering are separate flat views that leave saved order and Bought intact', async ({page,isMobile},testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:840});
  await page.goto('/');await useManualOrder(page);
  for(const name of ['אבוקדו','אורז','גזר','טחינה']) {await entry(page).fill(name);await entry(page).press('Enter');}
  const active=page.locator('.active-list .item-name');
  const history=page.locator('.history-list .item-name');
  const manual=await active.allTextContents(), bought=await history.allTextContents();
  expect(manual.slice(0,4)).toEqual(['טחינה','גזר','אורז','אבוקדו']);
  const snap=(state:string)=>page.screenshot({path:testInfo.outputPath(`category-view-${state}-${isMobile?'mobile':'desktop'}.png`),fullPage:true,animations:'disabled'});
  await page.evaluate(()=>document.fonts.ready);
  await sortMenu(page).click(); await snap('sort-menu');
  await page.getByRole('button',{name:'לפי קטגוריות',exact:true}).click();
  await expect(active).toHaveText(['גזר','אבוקדו','עגבניות שרי','לחם מחמצת','חלב','טחינה','אורז','פסטה']);
  await expect(page.locator('.active-list > li:not(.item)')).toHaveCount(0);
  await expect(history).toHaveText(bought);
  await snap('sorted');
  await page.getByRole('button',{name:'סינון לפי קטגוריה',exact:true}).click();
  await snap('filter-menu');
  await page.getByRole('button',{name:'פירות וירקות',exact:true}).click();
  await expect(active).toHaveText(['גזר','אבוקדו','עגבניות שרי']);
  await expect(history).toHaveText(bought);
  await expect(page.locator('.shopping-title .counter')).toHaveText('3/8');
  await snap('filtered');
  if(isMobile) await page.setViewportSize({width:320,height:840});
  await hasNoOverflow(page);
  await sortMenu(page).click();await page.getByRole('button',{name:'לפי הסדר הידני',exact:true}).click();
  await expect(active).toHaveText(['גזר','אבוקדו','עגבניות שרי']);
  await page.getByRole('button',{name:'ניקוי סינון',exact:true}).click();
  await expect(active).toHaveText(manual);
  await page.getByRole('button',{name:'סינון לפי קטגוריה',exact:true}).click();
  await page.getByRole('button',{name:'לחם ומאפים',exact:true}).click();
  await expect(active).toHaveText(['לחם מחמצת']);
  await page.getByRole('button',{name:'סימון לחם מחמצת כנקנה',exact:true}).click();
  await expect(page.getByText('אין כאן פריטים',{exact:true})).toBeVisible();
  await expect(history.first()).toHaveText('לחם מחמצת');
  await entry(page).fill('חלב');await entry(page).press('Enter');
  await expect(page.getByRole('button',{name:'ניקוי סינון',exact:true})).toHaveCount(0);
  await expect(active).toHaveText(manual.filter(name=>name!=='לחם מחמצת'));
  await page.reload();await useManualOrder(page); await expect(active).toHaveText(manual.filter(name=>name!=='לחם מחמצת'));
});

test('sort menu is identical across modes and direct hold-drag respects category boundaries',async ({page,context,isMobile})=>{
  if(isMobile) await page.setViewportSize({width:390,height:840});
  await page.goto('/');
  for(const name of ['אורז','גזר','טחינה']) {await entry(page).fill(name);await entry(page).press('Enter');}
  const sort=sortMenu(page), active=page.locator('.active-list .item-name'), menu=page.locator('.compact-sort .list-menu-panel button');
  await sort.click();const choices=await menu.allTextContents();expect(choices).toEqual(['ידני','א-ב','לפי קטגוריות']);
  await page.getByRole('button',{name:'לפי קטגוריות',exact:true}).click();
  await sort.click();await expect(menu).toHaveText(choices);await expect(menu.nth(2)).toHaveAttribute('aria-pressed','true');await sort.click();
  const sorted=await active.allTextContents();
  const rice=editTarget(page,'אורז');
  const cdp=isMobile?await context.newCDPSession(page):null;
  const coords=async(el:ReturnType<Page['locator']>,f=.5)=>{const r=(await el.boundingBox())!;return {x:r.x+r.width/2,y:r.y+r.height*f};};
  const down=async(p:{x:number;y:number})=>cdp?cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]}):(await page.mouse.move(p.x,p.y),await page.mouse.down());
  const move=async(p:{x:number;y:number})=>cdp?cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[p]}):page.mouse.move(p.x,p.y,{steps:6});
  const up=async()=>cdp?cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}):page.mouse.up();
  try {
    await down(await coords(rice));await expect(page.locator('.drag-ghost')).toHaveText('אורז');
    await move(await coords(row(page,'חלב, כמות 2'),.2));await expect(page.locator('.drop-before,.drop-after')).toHaveCount(0);
    await up();await expect(active).toHaveText(sorted);
    await down(await coords(rice));await expect(page.locator('.drag-ghost')).toHaveText('אורז');
    await move(await coords(row(page,'טחינה, כמות 1'),.2));await expect(row(page,'טחינה, כמות 1')).toHaveClass(/drop-before/);
    await up();await expect(active).toHaveText(sorted.map(name=>name==='טחינה'?'אורז':name==='אורז'?'טחינה':name));
    await expect(page.locator('.drag-ghost,.sort-handle,.editor')).toHaveCount(0);
    await sort.click();await page.getByRole('button',{name:'לפי הסדר הידני',exact:true}).click();
    await expect(active).toHaveText(['אורז','גזר','טחינה','עגבניות שרי','חלב','פסטה','לחם מחמצת']);
    await editTarget(page,'חלב').press('Alt+Home');
    await expect(active).toHaveText(['חלב','אורז','גזר','טחינה','עגבניות שרי','פסטה','לחם מחמצת']);
  } finally {await cdp?.detach();}
});

test('open item replaces its X with Back and leaves Delete next to Save in either section', async ({page,isMobile},testInfo)=>{
  await page.setViewportSize({width:isMobile?320:1280,height:850});
  await page.goto('/');
  const pasta=row(page,'פסטה, כמות 1');
  const editPasta=editTarget(page,'פסטה');
  await expect(pasta.getByRole('button',{name:'הסר פסטה',exact:true})).toBeVisible();
  await editPasta.click();
  const form=pasta.getByRole('form',{name:'עריכת פסטה'});
  const back=pasta.getByRole('button',{name:'חזרה',exact:true});
  await expect(back).toBeVisible();
  await expect(pasta.getByRole('button',{name:'הסר פסטה',exact:true})).toHaveCount(0);
  await expect(form.getByRole('button',{name:'שמירה',exact:true})).toBeVisible();
  await expect(form.getByRole('button',{name:'מחיקה',exact:true})).toBeVisible();
  await expect(form.getByRole('button',{name:'ביטול',exact:true})).toHaveCount(0);
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:testInfo.outputPath('editor-back-delete.png'),animations:'disabled'});
  await form.getByLabel('הערה',{exact:true}).fill('לא לשמור');
  await back.click();await expect(form).toHaveCount(0);await expect(editPasta).toBeFocused();
  await expect(pasta).not.toContainText('לא לשמור');
  await expect(pasta.getByRole('button',{name:'הסר פסטה',exact:true})).toBeVisible();
  await editPasta.click();
  await form.getByRole('button',{name:'מחיקה',exact:true}).click();
  await expect(pasta).toHaveCount(0);
  await page.locator('.toast').getByRole('button',{name:'ביטול',exact:true}).click();
  await expect(pasta).toBeVisible();
  const bought=page.getByRole('region',{name:'נקנה',exact:true});
  await bought.getByRole('button',{name:'עריכת בננות',exact:true}).click();
  const boughtForm=bought.getByRole('form',{name:'עריכת בננות'});
  await expect(bought.getByRole('button',{name:'הסר בננות',exact:true})).toHaveCount(0);
  await bought.getByRole('button',{name:'חזרה',exact:true}).click();
  await expect(bought.getByRole('button',{name:'החזרת בננות לרשימה',exact:true})).toBeVisible();
  await bought.getByRole('button',{name:'עריכת בננות',exact:true}).click();
  await boughtForm.getByRole('button',{name:'מחיקה',exact:true}).click();
  await expect(bought.getByRole('button',{name:'החזרת בננות לרשימה',exact:true})).toHaveCount(0);
  await hasNoOverflow(page);
});

test('categories are the default on opening a list and never rewrite its manual order', async ({page,isMobile},testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:850});
  const manual = ['גבינה ארוזה','גזר ארוז','טונה בשימורים','עגבניות שרי','אפונה קפואה'];
  const grouped = ['גזר ארוז','עגבניות שרי','גבינה ארוזה','טונה בשימורים','אפונה קפואה'];
  const original = JSON.stringify({active:manual.map(name=>({name,quantity:1,note:''})),history:[{name:'לחם',purchases:[{quantity:1,note:''}]},{name:'תפוח עץ',purchases:[{quantity:1,note:''}]}]});
  const key = 'sofrim:list:v1';
  await page.addInitScript(({key,original})=>{if(!localStorage.getItem(key))localStorage.setItem(key,original);},{key,original});
  await page.goto('/');
  const active=page.locator('.active-list .item-name'),history=page.locator('.history-list .item-name');
  const checkDefault = async () => {
    await expect(active).toHaveText(grouped);
    await expect(history).toHaveText(['לחם','תפוח עץ']);
    await expect(sortMenu(page)).toContainText('קטגוריות');
    expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(original);
  };
  await checkDefault();
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:testInfo.outputPath('category-default.png'),animations:'disabled'});
  if(isMobile) { await page.setViewportSize({width:320,height:850});await hasNoOverflow(page); }
  await sortMenu(page).click();
  await expect(page.getByRole('button',{name:'לפי קטגוריות',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'לפי הסדר הידני',exact:true}).click();
  await expect(active).toHaveText(manual);
  await sortMenu(page).click();await page.getByRole('button',{name:'מיון לפי א-ב',exact:true}).click();
  await expect(active).toHaveText(['אפונה קפואה','גבינה ארוזה','גזר ארוז','טונה בשימורים','עגבניות שרי']);
  await page.reload();await checkDefault();
});

test('active item quantity badges always show single units and a single kilogram', async ({page,isMobile},testInfo) => {
  if (isMobile) await page.setViewportSize({width:390,height:850});
  const samples = [
    {name:'גזר ארוז',quantity:1,unit:'each',note:'הערת דוגמה'},
    {name:'תפוחי אדמה',quantity:1,unit:'kg',note:''},
    {name:'גבינה',quantity:2,unit:'each',note:''},
    {name:'אורז',quantity:2,unit:'kg',note:''},
    {name:'בננות',quantity:1.25,unit:'kg',note:''},
  ];
  const key='sofrim:list:v1';
  const original=JSON.stringify({active:samples,history:[{name:'לחם',purchases:[{quantity:1,note:''}]}]});
  await page.addInitScript(({key,original})=>{if(!localStorage.getItem(key))localStorage.setItem(key,original);},{key,original});
  await page.goto('/');
  const check = async () => {
    for(const {name,quantity,unit} of samples) {
      const badge = editTarget(page,name).locator('.quantity');
      await expect(badge).toBeVisible();
      if(unit==='kg') {
        await expect(badge.locator('bdi')).toHaveText(String(quantity));
        await expect(badge).toContainText('ק״ג');
      } else await expect(badge).toHaveText(`×${quantity}`);
    }
    await expect(page.locator('.history-list .quantity')).toHaveCount(0);
    expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(original);
  };
  await check();
  await page.reload();await check();
  if(isMobile) {await page.setViewportSize({width:320,height:850});await check();await hasNoOverflow(page);}
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:testInfo.outputPath('all-quantity-badges.png'),animations:'disabled'});
});
