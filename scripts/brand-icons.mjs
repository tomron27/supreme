// Regenerate the browser and install icons from the same mark used in the header.
// Run with Playwright Chromium installed, or set CHROME_BIN to a local Chrome.
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const mark = await readFile(new URL('../src/supreme-mark.svg', import.meta.url), 'utf8');
const asset = name => new URL(`../public/${name}`, import.meta.url);
await writeFile(asset('icon.svg'), mark);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
try {
  const page = await browser.newPage();
  for (const [name, size, maskable, apple] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable.png', 512, true], ['apple-touch-icon.png', 180, false, true]]) {
    await page.setViewportSize({ width: size, height: size });
    // The mark is reduced and centered on maskable icons, so its label
    // stays in the central safe circle even when Android crops the corners.
    const inner = maskable ? mark.replace('<svg ', '<svg x="72" y="72" width="368" height="368" ') : mark;
    const svg = maskable ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path fill="#154337" d="M0 0h512v512H0z"/>${inner}</svg>` : inner;
    await page.setContent(`<body style="margin:0;${apple ? 'background:#154337' : ''}"><div style="width:100vw;height:100vh;line-height:0">${svg}</div></body>`);
    await page.screenshot({ path: fileURLToPath(asset(name)), omitBackground: true });
  }
} finally { await browser.close(); }
