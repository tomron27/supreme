import { chromium, devices } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'test-results/previews');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
try {
  const baseUrl = process.env.PREVIEW_URL ?? 'http://localhost:4173';
  const mobile = await browser.newPage({ ...devices['Pixel 7'], viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
  const narrow = await browser.newPage({ ...devices['Pixel 7'], viewport: { width: 320, height: 830 }, deviceScaleFactor: 1 });
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  for (const [label, page] of [['android', mobile], ['narrow', narrow], ['desktop', desktop]]) {
    await page.goto(baseUrl);
    await page.getByRole('heading', { name: 'רשימת הקניות' }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${out}/supreme-${label}.png`, fullPage: label !== 'android' });
  }
  for (const [label, page] of [['android', mobile], ['narrow', narrow], ['desktop', desktop]]) {
    const entry = page.getByRole('combobox');
    await entry.fill('חלב');
    await page.getByRole('option', { name: /כבר ברשימה/ }).waitFor();
    await page.screenshot({ path: `${out}/supreme-${label}-duplicate.png` });
    await entry.press('Escape');
    await page.getByRole('button', { name: 'החזרת בננות לרשימה' }).click();
    await page.getByRole('button', { name: 'עריכת בננות' }).click();
    await page.getByLabel('כמות', { exact: true }).fill('12');
    await page.getByLabel('הערה', { exact: true }).fill('רק אם יש Oatly (1L)');
    await page.screenshot({ path: `${out}/supreme-${label}-edit.png` });
  }
} finally {
  await browser.close();
}
