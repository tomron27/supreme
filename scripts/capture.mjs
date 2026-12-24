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
    await page.screenshot({ path: `${out}/sofrim-${label}.png`, fullPage: label !== 'android' });
  }
  await mobile.getByRole('combobox').fill('חלב');
  await mobile.getByRole('option', { name: /כבר ברשימה/ }).waitFor();
  await mobile.screenshot({ path: `${out}/sofrim-android-duplicate.png` });
  await mobile.getByRole('combobox').press('Escape');
  await mobile.getByRole('button', { name: 'החזרת בננות לרשימה' }).tap();
  await mobile.getByRole('button', { name: 'עריכת בננות' }).tap();
  await mobile.screenshot({ path: `${out}/sofrim-android-edit.png` });
} finally {
  await browser.close();
}
