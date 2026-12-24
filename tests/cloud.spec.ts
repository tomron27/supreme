import { test, expect } from '@playwright/test';
import type { BrowserContext, Page, WebSocketRoute } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { project } from '../src/data/list';
import type { Operation, Snapshot } from '../src/data/list';

const site = 'http://localhost:4174';
const api = 'https://supreme-test.invalid';
const vercelConfig = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as {
  headers: Array<{ headers: Array<{ key: string; value: string }> }>;
};
const livePolicy = vercelConfig.headers.flatMap(rule => rule.headers)
  .find(header => header.key === 'Content-Security-Policy')?.value;
if (!livePolicy) throw new Error('Missing staging Content Security Policy');
// Enforce the actual staging policy in Chrome, permitting only the test backend in place of the live one.
const testPolicy = livePolicy.replace(/(https:\/\/|wss:\/\/)[\w.-]+\.supabase\.co\b/g, '$1supreme-test.invalid');
const buyer = 'buyer@example.invalid';
const partner = 'partner@example.invalid';
const outsider = 'outsider@example.invalid';
const entry = (page: Page) => page.getByRole('combobox', { name: 'שם פריט' });
const row = (page: Page, label: string) => page.getByRole('listitem', { name: label, exact: true });
const buy = (page: Page, item: string) => page.getByRole('button', { name: `סימון ${item} כנקנה`, exact: true });
async function add(page: Page, name: string) { await entry(page).fill(name); await entry(page).press('Enter'); }
async function edit(page: Page, name: string, quantity: string, note: string) {
  await page.getByRole('button', { name: `עריכת ${name}`, exact: true }).click();
  await page.getByLabel('כמות', { exact: true }).fill(quantity);
  await page.getByLabel('הערה', { exact: true }).fill(note);
  await page.getByRole('button', { name: 'שמירה' }).click();
}

function server() {
  let snapshot: Snapshot = { id: 'list-id', revision: 0, items: [] };
  const receipts = new Map<string, boolean>();
  const sockets = new Map<WebSocketRoute, { topic: string; ref: string }>();
  let loseResponse = false;
  let verifyCount = 0;
  const signInRequests = new Set<string>();
  const attempts = new Map<string, number>();
  const member = (id: string | undefined) => id === buyer || id === partner;
  function emit() {
    for (const [socket, { topic, ref }] of sockets) socket.send(JSON.stringify([ref, null, topic, 'postgres_changes', {
      ids: [123], data: { type: 'UPDATE', schema: 'public', table: 'grocery_lists', commit_timestamp: new Date().toISOString(),
        columns: [{ name: 'revision', type: 'int8' }], record: { revision: snapshot.revision } },
    }]));
  }
  const fakeSession = (email: string) => {
    const access = [Buffer.from('{"alg":"HS256"}').toString('base64url'),
      Buffer.from(JSON.stringify({ sub: email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'signature'].join('.');
    return { access_token: access, refresh_token: `refresh:${email}`, token_type: 'bearer', expires_in: 3600,
      user: { id: email, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {} } };
  };
  async function connect(context: BrowserContext) {
    await context.route(url => url.origin === site && (url.pathname === '/' || url.pathname === '/index.html'), async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': testPolicy } });
    });
    await context.route(`${api}/**`, async route => {
      const req = route.request();
      const routePath = new URL(req.url()).pathname.split('/').at(-1);
      const author = req.headers().authorization?.split('.')[1];
      const user = author ? (JSON.parse(Buffer.from(author, 'base64url').toString()) as { sub?: string }).sub : undefined;
      const cors = { 'access-control-allow-origin': site, 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const reply = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
      switch (routePath) {
        case 'otp': {
          const body = req.postDataJSON();
          expect(body.create_user).toBe(false);
          expect(body.code_challenge_method).toBe('s256');
          expect(body.code_challenge).toBeTruthy();
          signInRequests.add(body.email);
          return reply({});
        }
        case 'token': {
          if (new URL(req.url()).searchParams.get('grant_type') === 'pkce') {
            verifyCount++;
            const { auth_code, code_verifier } = req.postDataJSON();
            expect(code_verifier).toBeTruthy();
            const audience = String(auth_code).startsWith('test-') ? String(auth_code).slice(5) : '';
            if (!signInRequests.has(audience)) return reply({ code: 'otp_expired', msg: 'Link expired' }, 403);
            return reply(fakeSession(audience));
          }
          const { refresh_token } = req.postDataJSON();
          return reply(fakeSession(refresh_token.split(':')[1]));
        }
        case 'logout': return route.fulfill({ status: 204, headers: cors });
        case 'supreme_record_diagnostics': return reply(null);
        case 'grocery_snapshot': return reply(member(user) ? snapshot : null);
        case 'grocery_apply': {
          if (!member(user)) return reply({ code: '42501', message: 'No membership' }, 403);
          const data = req.postDataJSON();
          const op: Operation = {
            id: data.p_operation_id, kind: data.p_kind, name: data.p_name, generation: data.p_generation,
            ...(data.p_quantity !== null ? { details: { quantity: data.p_quantity, note: data.p_note, unit: data.p_unit }, newName: data.p_new_name ?? undefined } : {}),
          };
          const key = `${user}:${op.id}`;
          attempts.set(key, 1 + (attempts.get(key) ?? 0));
          let applied = receipts.get(key);
          if (applied === undefined) {
            const next = project(snapshot, op);
            applied = next !== snapshot;
            receipts.set(key, applied);
            snapshot = next;
            if (applied) emit();
          }
          if (loseResponse) { loseResponse = false; return route.abort('failed'); }
          return reply({ applied, snapshot });
        }
        default: throw new Error(`Unexpected Supabase endpoint: ${routePath}`);
      }
    });
    await context.routeWebSocket('wss://supreme-test.invalid/**', socket => {
      socket.onClose(() => sockets.delete(socket));
      socket.onMessage(value => {
        const [joinRef, ref, topic, event, payload] = JSON.parse(value.toString());
        if (event === 'phx_join') {
          const access = payload.access_token?.split('.')[1];
          const user = access ? JSON.parse(Buffer.from(access, 'base64url').toString()).sub : undefined;
          if (member(user)) sockets.set(socket, { topic, ref });
          socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {
            postgres_changes: payload.config.postgres_changes.map((filter: object) => ({ ...filter, id: 123 })),
          } }]));
        } else if (event === 'heartbeat' || event === 'phx_leave') {
          if (event === 'phx_leave') sockets.delete(socket);
          socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]));
        }
      });
    });
  }
  return { connect, get snapshot() { return snapshot; }, get sockets() { return sockets.size; },
    get verifyCount() { return verifyCount; }, get maxAttempts() { return Math.max(0, ...attempts.values()); },
    breakNextResponse() { loseResponse = true; } };
}

async function login(page: Page, email: string, wrongLinkFirst = false) {
  const requestLink = async () => {
    await page.getByLabel('כתובת מייל').fill(email);
    const request = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/otp'));
    await page.getByRole('button', { name: 'שליחת קישור כניסה', exact: true }).click();
    const sent = await request;
    await expect(page.getByRole('status')).toContainText('באותו מכשיר ובאותו דפדפן');
    const redirect = new URL(new URL(sent.url()).searchParams.get('redirect_to')!);
    expect(redirect.origin).toBe(site);
    expect(redirect.pathname).toBe('/');
    return redirect;
  };
  await page.goto(site);
  if (wrongLinkFirst) {
    const invalid = await requestLink();
    invalid.searchParams.set('code', 'bad-link');
    await page.goto(invalid.href);
    await expect(page.getByRole('alert')).toContainText('קישור הכניסה כבר לא תקף');
    expect(new URL(page.url()).search).toBe('');
  }
  const valid = await requestLink();
  valid.searchParams.set('code', `test-${email}`);
  await page.goto(valid.href);
  await expect.poll(() => new URL(page.url()).search).toBe('');
}

test('one-time email link gate, no shared data for nonmembers, sign-out hides and clears private cache', async ({ context, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, outsider, true);
  await expect(page.getByRole('heading', { name: 'אין גישה לרשימה' })).toBeVisible();
  expect(backend.verifyCount).toBe(2);
  await expect(entry(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'יציאה' }).click();
  await login(page, buyer);
  await expect(page.getByRole('heading', { name: 'רשימת הקניות' })).toBeVisible();
  await add(page, 'טחינה');
  await expect.poll(() => backend.snapshot.items.length).toBe(1);
  if (testInfo.project.name === 'Android emulation') await page.screenshot({ path: testInfo.outputPath('shared-android.png') });
  await page.getByRole('button', { name: 'יציאה' }).click();
  await expect(page.getByRole('heading', { name: 'כניסה לרשימת הקניות' })).toBeVisible();
  const logo = page.locator('img.brand-icon');
  await expect.poll(() => logo.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  if (testInfo.project.name === 'Android emulation') await page.screenshot({ path: testInfo.outputPath('login-android.png') });
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('supreme:')))).toEqual([]);
});

test('independent signed-in browsers sync quantity, notes and history over realtime', async ({ browser, context, page, isMobile }) => {
  const backend = server();
  await backend.connect(context);
  const second = await browser.newContext(isMobile ? { isMobile: true, viewport: { width: 393, height: 852 } } : {});
  try {
    await backend.connect(second);
    const teammate = await second.newPage();
    await Promise.all([login(page, buyer), login(teammate, partner)]);
    await expect(entry(teammate)).toBeVisible();
    await expect.poll(() => backend.sockets).toBe(2);
    await add(page, 'חלב');
    await expect(row(teammate, 'חלב, כמות 1')).toBeVisible();
    await entry(teammate).fill('חלב');
    await expect(teammate.getByRole('option')).toContainText('כבר ברשימה');
    await entry(teammate).press('Enter');
    await expect(teammate.getByRole('list', { name: 'פריטים לקנייה' }).getByRole('listitem')).toHaveCount(1);
    await edit(teammate, 'חלב', '4', 'רק במבצע');
    await expect(row(page, 'חלב, כמות 4')).toContainText('רק במבצע');
    await buy(page, 'חלב').click();
    await expect(page.locator('.toast')).toHaveCount(0);
    await expect(row(page, 'חלב, כמות 4')).toHaveCount(0);
    await teammate.getByRole('button', { name: 'החזרת חלב לרשימה' }).click();
    await expect(row(page, 'חלב, כמות 4')).toContainText('רק במבצע');
  } finally { await second.close(); }
});

test('offline outbox survives a reload, retries a lost acknowledgment and records one purchase', async ({ context, page }) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await add(page, 'אורז');
  await expect.poll(() => backend.snapshot.items.find(row => row.name === 'אורז')?.active).toBe(true);
  await expect(page.getByRole('button', { name: 'יציאה' })).toBeEnabled();
  await context.setOffline(true);
  await expect(page.locator('.device')).toHaveText('ללא חיבור');
  await edit(page, 'אורז', '3', 'בסמטי');
  await buy(page, 'אורז').click();
  await expect(page.getByRole('button', { name: 'החזרת אורז לרשימה' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'יציאה' })).toBeDisabled();
  expect(backend.snapshot.items[0].active).toBe(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'החזרת אורז לרשימה' })).toBeVisible();
  backend.breakNextResponse();
  await context.setOffline(false);
  await expect.poll(() => backend.snapshot.items[0].purchases).toEqual([{ quantity: 3, note: 'בסמטי' }]);
  await expect(page.getByRole('button', { name: 'יציאה' })).toBeEnabled();
  expect(backend.maxAttempts).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'החזרת אורז לרשימה' }).click();
  await expect(row(page, 'אורז, כמות 3')).toContainText('בסמטי');
});

async function hold(page: Page, target: ReturnType<Page['locator']>, touch: boolean) {
  const box = (await target.boundingBox())!;
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await expect(page.getByLabel('שם הפריט', { exact: true })).toBeVisible();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await cdp.detach(); }
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    try { await expect(page.getByLabel('שם הפריט', { exact: true })).toBeVisible(); }
    finally { await page.mouse.up(); }
  }
}

test('history row short tap restores, long press edits without restoring, and rename and kg sync', async ({ context, isMobile, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  await add(page, 'תפוזים');
  await hold(page, row(page, 'תפוזים, כמות 1').locator('.item-text'), isMobile);
  const name = page.getByLabel('שם הפריט', { exact: true });
  await name.fill('תפוזים לסחיטה');
  await expect(page.getByRole('button', { name: 'יח׳' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'ק״ג' }).click();
  await page.getByLabel('כמות', { exact: true }).fill('0.5');
  await page.getByLabel('הערה', { exact: true }).fill('טריים');
  await page.getByRole('button', { name: 'שמירה' }).click();
  const newName = 'תפוזים לסחיטה';
  await expect(row(page, `${newName}, כמות 0.5 ק״ג`)).toContainText('טריים');
  await buy(page, newName).click();
  const history = page.getByRole('button', { name: `החזרת ${newName} לרשימה` });
  const historyNameText = history.locator('bdi');
  await hold(page, historyNameText, isMobile);
  await expect(buy(page, newName)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ק״ג' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('כמות', { exact: true })).toHaveValue('0.5');
  if (testInfo.project.name === 'Android emulation') await page.locator('.history').screenshot({ path: testInfo.outputPath('history-edit-android.png') });
  await name.fill('תפוזים למיץ');
  await page.getByLabel('כמות', { exact: true }).fill('0.8');
  await page.getByLabel('הערה', { exact: true }).fill('גדולים');
  await page.getByRole('button', { name: 'שמירה' }).click();
  const restoreThroughName = page.getByRole('button', { name: 'החזרת תפוזים למיץ לרשימה' }).locator('bdi');
  if (isMobile) await restoreThroughName.tap();
  else await restoreThroughName.click();
  await expect(row(page, 'תפוזים למיץ, כמות 0.8 ק״ג')).toContainText('גדולים');
  await expect.poll(() => backend.snapshot.items.find(item => item.name === 'תפוזים למיץ')?.active).toBe(true);
  expect(backend.snapshot.items.find(item => item.name === 'תפוזים למיץ')?.purchases).toEqual([{ quantity: .5, note: 'טריים', unit: 'kg' }]);
});

test('pencil edits history, exact rename collisions are blocked, remove preserves backlog and delete confirms', async ({ context, page }) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  await add(page, 'גבינה');
  await add(page, 'ביצה');
  await buy(page, 'גבינה').click();
  const restore = page.getByRole('button', { name: 'החזרת גבינה לרשימה' });
  const pencil = page.getByRole('button', { name: 'עריכת גבינה', exact: true });
  await pencil.click();
  await page.getByLabel('שם הפריט', { exact: true }).fill('ביצה');
  await expect(page.getByText('כבר יש פריט בשם הזה.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'שמירה' })).toBeDisabled();
  await restore.click();
  await pencil.click();
  await page.getByRole('button', { name: 'הסרה מהרשימה' }).click();
  await expect(restore).toBeVisible();
  await pencil.click();
  await page.getByRole('button', { name: 'מחיקה', exact: true }).click();
  const decision = page.getByRole('dialog');
  await decision.getByRole('button', { name: 'ביטול' }).click();
  await expect(restore).toBeVisible();
  await page.getByRole('button', { name: 'מחיקה', exact: true }).click();
  await decision.getByRole('button', { name: 'מחיקה לצמיתות' }).click();
  await expect(restore).toHaveCount(0);
  await expect.poll(() => backend.snapshot.items.some(item => item.name === 'גבינה')).toBe(false);
  await add(page, 'גבינה');
  await expect(row(page, 'גבינה, כמות 1')).toBeVisible();
  await expect.poll(() => backend.snapshot.items.find(item => item.name === 'גבינה')?.purchases).toEqual([]);
});

test('Hebrew singular and plural trigger a warning; extending a name stays separate', async ({ context, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  await add(page, 'בננה');
  await add(page, 'בננות');
  const decision = page.getByRole('dialog');
  await expect(decision).toContainText('כבר יש ברשימה פריט בשם בננה');
  if (testInfo.project.name === 'Android emulation') await page.screenshot({ path: testInfo.outputPath('duplicate-warning-android.png') });
  await decision.getByRole('button', { name: 'מעבר לפריט הקיים' }).click();
  await expect(row(page, 'בננה, כמות 1')).toBeFocused();
  await expect(row(page, 'בננות, כמות 1')).toHaveCount(0);
  await add(page, 'בננות');
  await decision.getByRole('button', { name: 'הוספת פריט נפרד' }).click();
  await expect(row(page, 'בננות, כמות 1')).toBeVisible();
  await add(page, 'עגבניות');
  await add(page, 'עגבניות שרי');
  await expect(decision).not.toBeVisible();
  await expect(row(page, 'עגבניות שרי, כמות 1')).toBeVisible();
  await expect(row(page, 'עגבניות, כמות 1')).toBeVisible();
});


test('diagnostic export contains operation outcomes but not emails or grocery contents', async ({ page, context }) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  const name = 'פריט פרטי ליומן';
  const note = 'הערה פרטית ליומן';
  await add(page, name);
  await expect(row(page, `${name}, כמות 1`)).toBeVisible();
  await edit(page, name, '2', note);
  await expect.poll(() => backend.snapshot.items[0]?.note).toBe(note);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('supreme-diagnostics:v1') ?? '{}').rows?.filter((row: { event: string, outcome: string }) => row.event === 'list.write' && row.outcome === 'applied').length)).toBe(2);
  await page.getByText('יומן תקלות', { exact: true }).click();
  const promise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'הורדת יומן' }).click();
  const download = await promise;
  expect(download.suggestedFilename()).toBe('supreme-diagnostics.json');
  const stream = await download.createReadStream();
  let json = '';
  for await (const chunk of stream!) json += String(chunk);
  for (const literal of [name, note, buyer, 'test-buyer', 'refresh:']) expect(json).not.toContain(literal);
  expect(JSON.parse(json).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'auth.link_callback', outcome: 'ok' }),
    expect.objectContaining({ event: 'list.write', outcome: 'applied', action: 'edit', operationId: expect.any(String) }),
  ]));
  await page.getByRole('button', { name: 'ניקוי מהמכשיר' }).click();
  await expect(page.getByText('היומן נוקה מהמכשיר.')).toBeVisible();
});

test('English covers sign-in, diagnostics, list status and sign-out without losing the preference', async ({ context, page }) => {
  const backend = server();
  await backend.connect(context);
  await page.goto(site);
  await page.getByRole('button', { name: 'Switch to English' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to your shopping list' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.getByText('Diagnostics', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Download log' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear from device' }).click();
  await expect(page.getByRole('status')).toHaveText('The log was cleared from this device.');
  await page.getByLabel('Email address').fill(buyer);
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(page.getByText(/Open it on the same device and in the same browser/)).toBeVisible();
  await page.goto(`${site}/?code=test-${buyer}`);
  await expect(page.getByRole('heading', { name: 'Shopping list' })).toBeVisible();
  await expect(page.locator('.device')).toHaveText('Shared list');
  await expect(page.getByText('Your list is empty')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to your shopping list' })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
