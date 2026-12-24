import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const entry = (page: Page) => page.getByRole('combobox', { name: 'שם פריט' });
const row = (page: Page, label: string) => page.getByRole('listitem', { name: label, exact: true });
const edit = (page: Page, item: string) => page.getByRole('button', { name: `עריכת ${item}`, exact: true });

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
  await expect(edit(page, 'חלב')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('list', { name: 'פריטים לקנייה' }).getByRole('listitem')).toHaveCount(4);
  for (const name of ['חלב ללא לקטוז', 'חלב שיבולת שועל']) {
    await entry(page).fill(name);
    await entry(page).press('Enter');
    await expect(row(page, `${name}, כמות 1`)).toBeVisible();
  }
  await entry(page).fill('חלב');
  await expect(page.getByRole('option')).toHaveCount(3);
  await page.getByRole('button', { name: 'מעבר לפריט הקיים' }).click();
  await expect(row(page, 'חלב, כמות 2')).toBeFocused();
  await expect(page.getByRole('list', { name: 'פריטים לקנייה' }).getByRole('listitem')).toHaveCount(6);
});

test('restoring with keyboard copies the last saved quantity and note', async ({ page }) => {
  await page.goto('/');
  await entry(page).fill('בננ');
  await entry(page).press('ArrowDown');
  await entry(page).press('ArrowDown');
  await expect(page.getByRole('option', { name: /בננות נקנה בעבר/ })).toHaveAttribute('aria-selected', 'true');
  await entry(page).press('Enter');
  await expect(row(page, 'בננות, כמות 5')).toContainText('לא בשלות מדי');
  await edit(page, 'בננות').click();
  await expect(page.getByLabel('כמות', { exact: true })).toHaveValue('5');
  await expect(page.getByLabel('הערה', { exact: true })).toHaveValue('לא בשלות מדי');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(edit(page, 'בננות')).toBeFocused();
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
  await expect(page.getByText('סומן כנקנה')).toHaveCount(0);
  await restoreMilk.click();
  await expect(row(page, 'חלב, כמות 2')).toContainText('3% שומן');
  await edit(page, 'חלב').click();
  await page.getByLabel('כמות', { exact: true }).fill('4');
  await page.getByLabel('הערה', { exact: true }).fill('פתוח רק אם במבצע');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await buyMilk.click();
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.reload();
  await restoreMilk.click();
  await expect(row(page, 'חלב, כמות 4')).toContainText('פתוח רק אם במבצע');
  await edit(page, 'חלב').click();
  await page.getByLabel('הערה', { exact: true }).clear();
  await page.getByRole('button', { name: 'שמירה' }).click();
  await buyMilk.click();
  await restoreMilk.click();
  await expect(row(page, 'חלב, כמות 4').locator('.item-note')).toHaveCount(0);
});

test('a saved edit for a previously purchased item survives removing it without recording a purchase', async ({ page }) => {
  await page.goto('/');
  const restore = page.getByRole('button', { name: 'החזרת בננות לרשימה' });
  await restore.click();
  await edit(page, 'בננות').click();
  await page.getByLabel('כמות', { exact: true }).fill('4');
  await page.getByLabel('הערה', { exact: true }).fill('הערה אחרונה');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await edit(page, 'בננות').click();
  await page.getByRole('button', { name: 'הסרה מהרשימה' }).click();
  await page.reload();
  await restore.click();
  await expect(row(page, 'בננות, כמות 4')).toContainText('הערה אחרונה');
});

test('cancel edits; revise quantity and note; remove without recording purchase', async ({ page }) => {
  await page.goto('/');
  await edit(page, 'פסטה').click();
  await page.getByRole('button', { name: 'הגדלת כמות' }).click();
  await page.getByLabel('הערה', { exact: true }).fill('רק במבצע');
  await page.getByRole('button', { name: 'ביטול' }).click();
  await expect(row(page, 'פסטה, כמות 1')).not.toContainText('רק במבצע');
  await edit(page, 'פסטה').click();
  await page.getByLabel('כמות', { exact: true }).fill('0');
  await expect(page.getByRole('button', { name: 'שמירה' })).toBeDisabled();
  await page.getByLabel('כמות', { exact: true }).fill('3');
  await page.getByLabel('הערה', { exact: true }).fill('רק במבצע');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(row(page, 'פסטה, כמות 3')).toContainText('רק במבצע');
  await edit(page, 'פסטה').click();
  await page.getByRole('button', { name: 'הסרה מהרשימה' }).click();
  await expect(row(page, 'פסטה, כמות 3')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'החזרת פסטה לרשימה' })).toHaveCount(0);
  await page.locator('.toast').getByRole('button', { name: 'ביטול' }).click();
  await expect(row(page, 'פסטה, כמות 3')).toContainText('רק במבצע');
});

test('320px layout wraps long inputs and controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 830 });
  await page.goto('/');
  const name = 'ע'.repeat(80);
  await entry(page).fill(name);
  await hasNoOverflow(page);
  await entry(page).press('Enter');
  await edit(page, name).click();
  const stepper = (await page.locator('.stepper').boundingBox())!;
  const noteField = (await page.locator('.note-field').boundingBox())!;
  expect(noteField.y).toBeGreaterThanOrEqual(stepper.y + stepper.height);
  await page.getByLabel('הערה', { exact: true }).fill('M'.repeat(160));
  await hasNoOverflow(page);
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(row(page, `${name}, כמות 1`)).toContainText('M'.repeat(160));
  await hasNoOverflow(page);
});

test('production cache reloads offline, retains locally saved data and has declared icons', async ({ page, context, request }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const manifest = await (await request.get('/manifest.webmanifest')).json();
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
  expect(await x('.brand-wordmark')).toBeGreaterThan(await x('.device'));
  expect(await x('.hero-copy')).toBeGreaterThan(await x('.grocery-art'));
  if (page.viewportSize()!.width >= 760) expect(await x('.shopping')).toBeGreaterThan(await x('.history'));
  expect(await x('.add-input')).toBeGreaterThan(await x('.add-button'));
  expect(await x('.check-button')).toBeGreaterThan(await x('.item-text'));
  expect(await x('.item-text')).toBeGreaterThan(await x('.quantity'));
  expect(await x('.quantity')).toBeGreaterThan(await x('.item-edit'));
  expect(await x('.history-list bdi')).toBeGreaterThan(await x('.reuse'));
  await expect(entry(page)).toHaveCSS('direction', 'rtl');

  await entry(page).fill('חלב');
  await expect(entry(page)).toHaveCSS('direction', 'rtl');
  expect(await x('.choice-icon')).toBeGreaterThan(await x('.choices bdi'));
  const name = 'Oatly חלב שיבולת שועל (1L)';
  await entry(page).fill(name);
  await expect(entry(page)).toHaveCSS('direction', 'ltr');
  await expect(page.getByRole('option').first().locator('bdi').first()).toHaveCSS('direction', 'ltr');
  await entry(page).press('Enter');

  await edit(page, name).click();
  expect(await x('.stepper')).toBeGreaterThan(await x('.note-field'));
  expect(await x('.stepper button:first-child')).toBeLessThan(await x('#edit-quantity'));
  expect(await x('#edit-quantity')).toBeLessThan(await x('.stepper button:last-child'));
  expect(await x('.edit-actions .primary')).toBeGreaterThan(await x('.edit-actions .delete'));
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
