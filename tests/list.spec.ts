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

test('reuse starts clean; quantity and note are independently opt-in, and persist', async ({ page }) => {
  await page.goto('/');
  await entry(page).fill('בננ');
  await entry(page).press('ArrowDown');
  await entry(page).press('ArrowDown');
  await expect(page.getByRole('option', { name: /בננות נקנה בעבר/ })).toHaveAttribute('aria-selected', 'true');
  await entry(page).press('Enter');
  const bananas = row(page, 'בננות, כמות 1');
  await expect(bananas).toBeVisible();
  await expect(bananas).not.toContainText('לא בשלות מדי');
  await edit(page, 'בננות').click();
  await expect(page.getByLabel('כמות', { exact: true })).toHaveValue('1');
  await expect(page.getByLabel('הערה', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'כמות 5', exact: true }).click();
  await expect(page.getByLabel('הערה', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: /הערה: לא בשלות מדי/ }).click();
  await expect(page.getByLabel('כמות', { exact: true })).toHaveValue('5');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(edit(page, 'בננות')).toBeFocused();
  await page.reload();
  await expect(row(page, 'בננות, כמות 5')).toContainText('לא בשלות מדי');
  await expect(page.getByRole('list', { name: 'פריטים שאפשר להחזיר' })).not.toContainText('בננות');
});

test('buy, undo, buy again and reuse without copying former details', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'סימון חלב כנקנה' }).click();
  await expect(row(page, 'חלב, כמות 2')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'החזרת חלב לרשימה' })).toBeVisible();
  await page.locator('.toast').getByRole('button', { name: 'ביטול' }).click();
  await expect(row(page, 'חלב, כמות 2')).toContainText('3% שומן');
  await expect(page.getByRole('button', { name: 'החזרת חלב לרשימה' })).toHaveCount(0);
  await page.getByRole('button', { name: 'סימון חלב כנקנה' }).click();
  await page.getByRole('button', { name: 'החזרת חלב לרשימה' }).click();
  await expect(row(page, 'חלב, כמות 1')).toBeVisible();
  await expect(row(page, 'חלב, כמות 1')).not.toContainText('3% שומן');
  await page.locator('.toast').getByRole('button', { name: 'ביטול' }).click();
  await expect(row(page, 'חלב, כמות 1')).toBeVisible();
  await expect(row(page, 'חלב, כמות 2')).toHaveCount(0);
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
