import { chromium, devices } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const language = process.env.PREVIEW_LANG === 'en' ? 'en' : 'he';
const copy = JSON.parse(await readFile(new URL('../tests/fixtures/preview-copy.json', import.meta.url), 'utf8'))[language];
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
    if (language === 'en') await page.getByRole('button', { name: 'Switch to English' }).click();
    await page.getByRole('heading', { name: copy.heading }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${out}/supreme-${label}.png`, fullPage: true });
  }
  for (const [label, page] of [['android', mobile], ['narrow', narrow], ['desktop', desktop]]) {
    const entry = page.getByRole('combobox');
    await entry.fill(copy.item);
    await page.getByRole('option', { name: new RegExp(copy.existing) }).waitFor();
    await page.screenshot({ path: `${out}/supreme-${label}-duplicate.png` });
    await entry.press('Escape');
    await page.getByRole('button', { name: copy.restore }).click();
    await page.getByRole('button', { name: copy.edit }).click();
    await page.getByLabel(copy.quantity, { exact: true }).fill('12');
    await page.getByLabel(copy.note, { exact: true }).fill(copy.sampleNote);
    await page.screenshot({ path: `${out}/supreme-${label}-edit.png` });
  }
} finally {
  await browser.close();
}
