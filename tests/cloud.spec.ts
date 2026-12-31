import { test, expect } from '@playwright/test';
import type { BrowserContext, Locator, Page, WebSocketRoute } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { project } from '../src/data/list';
import { categoryKey } from '../src/categoryDictionary';
import type { Operation, Snapshot } from '../src/data/list';

async function popupBack(dialog: Locator, language: string = 'he') {
  const back = dialog.getByRole('button', {name:language==='he'?'סגירה':'Close',exact:true});
  await expect(back).toHaveClass(/popup-back/);
  await expect(back.locator('svg path')).toHaveAttribute('d','M19 12H5m6-6-6 6 6 6');
  const bounds = (await dialog.boundingBox())!;
  const button = (await back.boundingBox())!;
  expect(button.x-bounds.x).toBeGreaterThanOrEqual(0);
  expect(button.x-bounds.x).toBeLessThanOrEqual(25);
  expect(button.y-bounds.y).toBeGreaterThanOrEqual(0);
  expect(button.y-bounds.y).toBeLessThanOrEqual(25);
  expect(button.width).toBeGreaterThanOrEqual(44);
  expect(button.height).toBeGreaterThanOrEqual(44);
  const heading = dialog.locator('.popup-header h2:visible');
  await expect(heading).toHaveCSS('text-align','center');
  const title = (await heading.boundingBox())!;
  expect(Math.abs((title.x+title.width/2)-(bounds.x+bounds.width/2))).toBeLessThanOrEqual(9);
  return back;
}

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
const relative = 'relative@example.invalid';
const entry = (page: Page) => page.getByRole('combobox', { name: 'שם פריט' });
const row = (page: Page, label: string) => page.getByRole('listitem', { name: label, exact: true });
const buy = (page: Page, item: string) => page.getByRole('button', { name: `סימון ${item} כנקנה`, exact: true });
async function add(page: Page, name: string) { await entry(page).fill(name); await entry(page).press('Enter'); }
const editTarget = (page: Page, item: string) => page.getByRole('button', { name: `עריכת ${item}`, exact: true });
const topMenu = (page: Page) => page.getByRole('button', { name: /^(אפשרויות נוספות|More options)$/ });
const sortMenu = (page: Page) => page.getByRole('button', { name: 'מיון', exact: true });
async function useManualOrder(page: Page) {
  await sortMenu(page).click();
  await page.getByRole('button',{name:'לפי הסדר הידני',exact:true}).click();
}
async function openSettings(page: Page) {
  await topMenu(page).click();
  await page.getByRole('button', { name: /^(הגדרות חשבון|Account settings)$/ }).click();
}
async function edit(page: Page, name: string, quantity: string, note: string) {
  await editTarget(page, name).click();
  await page.getByLabel('כמות', { exact: true }).fill(quantity);
  await page.getByLabel('הערה', { exact: true }).fill(note);
  await page.getByRole('button', { name: 'שמירה' }).click();
}

async function installGoogleInviteFixture(context: BrowserContext) {
  await context.addInitScript(()=>{
      let complete:(r:{credential:string})=>void;
      Reflect.set(window,'google',{accounts:{id:{
        initialize(options:{nonce:string;callback:typeof complete}) { if(!/^[0-9a-f]{64}$/.test(options.nonce))throw Error('Nonce missing'); complete=options.callback; },
        renderButton(el:HTMLElement, options:{locale:string}) { const b=document.createElement('button'); b.setAttribute('type','button');b.textContent=options.locale==='en'?'Continue with Google':'המשך עם Google';b.addEventListener('click',()=>complete({credential:'header.identity.signature'}));el.append(b); },
      }}});
    });
}

function server() {
  const categoryChoices = new Map<string,Map<string,{key:string;name:string;category:string}>>();
  const legacy = 'list-id';
  const lists = new Map([[legacy, { name: 'Shopping list', legacy: true, owner: buyer, editors: new Set([partner]) }]]);
  const snapshots = new Map<string, Snapshot>([[legacy, { id: legacy, revision: 0, items: [] }]]);
  const readers = new Map<string,Set<string>>();
  const previousMembers = new Set<string>();
  let refuseExport = false;
  let deleteCalls = 0;
  const invites = new Map<string, { list: string; email: string | null; direct?: boolean; mayOnboard?: boolean; accepted?: string; expiresAt?: string; issuer?: string; role?: 'editor'|'reader'; handle?:string }>();
  const receipts = new Map<string, boolean>();
  const apiTokens = new Map<string,{owner:string;id:string;listId:string;label:string;role:'editor'|'reader';createdAt:string;fromShare:boolean;limited:boolean;token?:string}>();
  const legacyToken=()=>`sup_v1_${(crypto.randomUUID()+crypto.randomUUID()).replaceAll('-','')}`;
  const sockets = new Map<WebSocketRoute, { topic: string; ref: string; list: string; user: string }>();
  const missedEvents = new Set<string>();
  let syncHold: { user: string; entered: () => void; resumed: Promise<void> } | undefined;
  let loseResponse = false;
  let rejectCategorySave = false;
  let verifyCount = 0;
  const appInvites=new Map<string,{email:string|null;used:boolean}>();
  const signInRequests = new Set<string>();
  const attempts = new Map<string, number>();
  let googleAccount = relative;
  let googleFull=false,googlePause=false;
  const friendByIssuer=new Map<string,string>();
  const friendUsed=new Map<string,number>();
  const uploadedDiagnostics: { user: string | undefined; eventIds: string[] }[] = [];
  const traffic: { user: string | undefined; rpc: string; requestBytes: number; responseBytes: number }[] = [];
  const roleOf = (list: string, id: string | undefined) => !id ? null : lists.get(list)?.owner === id ? 'owner' :
    lists.get(list)?.editors.has(id) ? 'editor' : readers.get(list)?.has(id) ? 'reader' : null;
  const member = (list: string, id: string | undefined) => Boolean(roleOf(list,id));
  const writable = (list: string, id: string | undefined) => ['owner','editor'].includes(roleOf(list,id) ?? '');
  function emit(snapshot: Snapshot) {
    for (const [socket, { topic, ref, list, user }] of sockets) if (list === snapshot.id && member(list, user) && !missedEvents.has(user)) socket.send(JSON.stringify([ref, null, topic, 'postgres_changes', {
      ids: [123], data: { type: 'UPDATE', schema: 'public', table: 'grocery_lists', commit_timestamp: new Date().toISOString(),
        columns: [{ name: 'revision', type: 'int8' }], record: { revision: snapshot.revision } },
    }]));
  }
  const fakeSession = (email: string) => {
    const access = [Buffer.from('{"alg":"HS256"}').toString('base64url'),
      Buffer.from(JSON.stringify({ sub: email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'signature'].join('.');
    return { access_token: access, refresh_token: `refresh:${email}`, token_type: 'bearer', expires_in: 3600,
      user: { id: email, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: email === buyer ? { given_name: 'Tom', full_name: 'Tom Test' } : {} } };
  };
  async function connect(context: BrowserContext) {
    // The desktop clipboard is shared across test workers. Keep each browser's
    // copied test invitation independent of concurrent browser sessions.
    await context.addInitScript(() => {
      let copied = '';
      Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{
        readText: async () => copied,
        writeText: async (value: string) => { copied = value; },
      }});
    });
    await context.route(url => url.origin === site && (url.pathname === '/' || url.pathname === '/index.html'), async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': testPolicy } });
    });
    await context.route(`${site}/api/v1/internal/google-invite`, async route => {
      const {kind,code,credential,nonce,...other}=route.request().postDataJSON();
      expect(credential).toBe('header.identity.signature');
      expect(nonce).toMatch(/^[0-9a-f]{64}$/);
      expect(other).toEqual({});
      const invite=kind==='app'?appInvites.get(code):invites.get(code);
      const existing=[buyer,partner].includes(googleAccount)||previousMembers.has(googleAccount);
      if (googlePause) return route.fulfill({status:429,json:{error:'rate_limited'}});
      if (existing) return route.fulfill({json:{ok:true,newAccount:false}});
      if (googleFull) return route.fulfill({status:409,json:{error:'signup_full'}});
      if (!invite || ('used' in invite && invite.used) || ('accepted' in invite && invite.accepted) || (invite.email!==null&&invite.email!==googleAccount))
        return route.fulfill({status:403,json:{error:'invite_unavailable'}});
      invite.email=googleAccount;
      return route.fulfill({json:{ok:true,newAccount:true}});
    });
    await context.route(`${api}/**`, async route => {
      const req = route.request();
      const routePath = new URL(req.url()).pathname.split('/').at(-1);
      const author = req.headers().authorization?.split('.')[1];
      const user = author ? (JSON.parse(Buffer.from(author, 'base64url').toString()) as { sub?: string }).sub : undefined;
      const cors = { 'access-control-allow-origin': site, 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const reply = (json: unknown, status = 200) => {
        if (new URL(req.url()).pathname.includes('/rest/v1/rpc/')) traffic.push({ user, rpc: routePath!,
          requestBytes: Buffer.byteLength(req.postData() ?? ''), responseBytes: Buffer.byteLength(JSON.stringify(json) ?? '') });
        return route.fulfill({ status, json, headers: cors });
      };
      switch (routePath) {
        case 'authorize': {
          const url = new URL(req.url());
          expect(url.searchParams.get('provider')).toBe('google');
          expect(url.searchParams.get('code_challenge_method')).toBe('s256');
          expect(url.searchParams.get('prompt')).toBe('select_account');
          const returnTo = new URL(url.searchParams.get('redirect_to')!);
          expect(returnTo.href).toBe(`${site}/`);
          const appInvite=[...appInvites.values()].find(invite => !invite.used && invite.email===googleAccount);
          if (appInvite || [...invites.values()].some(invite => !invite.accepted && invite.email === googleAccount)) {
            if (appInvite) { appInvite.used=true; previousMembers.add(googleAccount); }
            signInRequests.add(googleAccount);
            returnTo.searchParams.set('code', `test-${googleAccount}`);
          } else returnTo.searchParams.set('error', 'access_denied');
          return route.fulfill({ status: 302, headers: { location: returnTo.href } });
        }
        case 'otp': {
          const body = req.postDataJSON();
          expect(body.create_user).toBe(false);
          expect(body.code_challenge_method).toBe('s256');
          expect(body.code_challenge).toBeTruthy();
          signInRequests.add(body.email);
          return reply({});
        }
        case 'token': {
          if (new URL(req.url()).searchParams.get('grant_type') === 'id_token') {
            const payload=req.postDataJSON();
            expect(payload.provider).toBe('google');
            expect(payload.id_token).toBe('header.identity.signature');
            expect(payload.nonce).toMatch(/^[0-9a-f]{64}$/);
            const app=[...appInvites.values()].find(i=>!i.used&&i.email===googleAccount);
            const list=[...invites.values()].find(i=>!i.accepted&&i.email===googleAccount);
            if (app) { app.used=true; previousMembers.add(googleAccount); }
            if (!app && !list && !signInRequests.has(googleAccount) && ![buyer,partner].includes(googleAccount) && !previousMembers.has(googleAccount)) return reply({code:'access_denied'},403);
            return reply(fakeSession(googleAccount));
          }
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
        case 'grocery_my_categories': return user ? reply([...categoryChoices.get(user)?.values() ?? []]) : reply({code:'42501'},403);
        case 'grocery_set_my_category': {
          if (rejectCategorySave) { rejectCategorySave = false; return reply({code:'temporary_error'},503); }
          if (!user) return reply({code:'42501'},403);
          const {p_key,p_name,p_category} = req.postDataJSON();
          const personal = categoryChoices.get(user) ?? new Map();
          if (p_category === null) personal.delete(p_key);
          else personal.set(p_key,{key:p_key,name:p_name,category:p_category});
          categoryChoices.set(user,personal); return reply(null);
        }
        case 'supreme_record_diagnostics': {
          const data = req.postDataJSON();
          uploadedDiagnostics.push({user, eventIds:data.p_events.map((event: {id: string}) => event.id)});
          return reply(null);
        }
        case 'grocery_share_controls': {
          const {p_list}=req.postDataJSON();
          if (!writable(p_list,user)) return reply({code:'42501'},403);
          return reply({pending:[...invites.values()].filter(i=>i.list===p_list && i.issuer===user && i.handle && !i.accepted)
            .map(i=>({id:i.handle,role:i.role,expiresAt:i.expiresAt,reserved:Boolean(i.email)})),
          agents:[...apiTokens.values()].filter(agent=>agent.owner===user && agent.listId===p_list)
            .map(({id,label,role,createdAt,fromShare,limited})=>({id,label,role,createdAt,fromShare,limited})),
          canManageMembers:roleOf(p_list,user)==='owner',
          members:[]});
        }
        case 'grocery_cancel_share_link': {
          const {p_list,p_handle}=req.postDataJSON();
          if (!writable(p_list,user)) return reply({code:'42501'},403);
          const entry=[...invites.entries()].find(([,i])=>i.list===p_list && i.issuer===user && i.handle===p_handle && !i.accepted);
          return reply(Boolean(entry && invites.delete(entry[0])));
        }
        case 'supreme_revoke_api_token': {
          const {p_token_id}=req.postDataJSON();
          return reply(apiTokens.get(p_token_id)?.owner===user && apiTokens.delete(p_token_id));
        }
        case 'grocery_list_directory': return reply([...lists.entries()].filter(([id]) => member(id, user))
          .map(([id,l]) => ({ id, name: l.name, legacy: l.legacy, role: roleOf(id,user) })));
        case 'grocery_can_create_list': return reply(Boolean(user && (previousMembers.has(user) || [...lists.keys()].some(id => member(id,user)))));
        case 'grocery_create_list': {
          if (!user || !previousMembers.has(user) && ![...lists.keys()].some(id => member(id,user))) return reply({ code: '42501' },403);
          const id = crypto.randomUUID();
          lists.set(id, { name: req.postDataJSON().p_name.trim(), legacy: false, owner: user, editors: new Set() });
          snapshots.set(id, { id, revision: 0, items: [] });
          return reply(id);
        }
        case 'grocery_can_export': return reply(!refuseExport && writable(req.postDataJSON().p_list,user));
        case 'grocery_rename_list': {
          const {p_list,p_name}=req.postDataJSON(); const list=lists.get(p_list);
          if (!list || !user || list.owner!==user) return reply({code:'42501'},403);
          list.name=p_name; return reply(list.name);
        }
        case 'grocery_delete_list': {
          const { p_list } = req.postDataJSON();
          const list = lists.get(p_list);
          if (!list || !user || list.owner !== user) return reply({ code: '42501' },403);
          deleteCalls++;
          previousMembers.add(list.owner);
          for (const editor of list.editors) previousMembers.add(editor);
          for (const reader of readers.get(p_list) ?? []) previousMembers.add(reader);
          readers.delete(p_list); lists.delete(p_list); snapshots.delete(p_list);
          for (const [code,invite] of invites) if (invite.list === p_list) invites.delete(code);
          return reply(true);
        }
        case 'grocery_unified_share_link':
        case 'grocery_direct_share_link_for_role': {
          const unified=routePath==='grocery_unified_share_link';
          const { p_list, p_create=unified, p_role } = req.postDataJSON();
          if (!user || !writable(p_list,user)) return reply({code:'42501'},403);
          if (!['editor','reader'].includes(p_role)) return reply({code:'22023'},400);
          const known = [...invites].find(([,x])=>x.list===p_list && x.direct && !x.accepted && x.role===p_role && x.issuer===user && Boolean(x.handle)===unified && (!unified || !x.email));
          if (known) return reply({code:known[0],expiresAt:known[1].expiresAt,mayOnboard:known[1].mayOnboard,role:known[1].role});
          if (!p_create) return reply(null);
          const code=crypto.randomUUID();
          const invite={list:p_list,email:null,direct:true,mayOnboard:user===buyer,role:p_role,issuer:user,handle:unified ? crypto.randomUUID() : undefined,expiresAt:new Date(Date.now()+7*86400_000).toISOString()};
          invites.set(code,invite);
          return reply({code,expiresAt:invite.expiresAt,mayOnboard:invite.mayOnboard,role:p_role});
        }
        case 'supreme_can_invite_users': return reply(user===buyer);
        case 'supreme_create_app_invitation': {
          if (user!==buyer) return reply({ code:'42501' },403);
          const code=crypto.randomUUID();
          appInvites.set(code,{email:null,used:false});
          return reply({code,expiresAt:new Date(Date.now()+7*86400_000).toISOString()});
        }
        case 'supreme_friend_invite_state': {
          if (!user) return reply({code:'42501'},403);
          return reply({used:friendUsed.get(user)??0,limit:user===buyer?null:10});
        }
        case 'supreme_copy_friend_invite': {
          if (!user) return reply({code:'42501'},403);
          if (googleFull) return reply({state:'full'});
          const used=friendUsed.get(user)??0, limit=user===buyer?null:10;
          if(limit!==null&&used>=limit)return reply({state:'capped',used,limit});
          let code=friendByIssuer.get(user);
          if(code&&appInvites.get(code)?.used)code=undefined;
          if(!code){code=crypto.randomUUID();friendByIssuer.set(user,code);appInvites.set(code,{email:null,used:false});}
          return reply({state:'ready',code,expiresAt:new Date(Date.now()+365*86400_000).toISOString(),used,limit});
        }
        case 'supreme_invitation_open': {
          const {p_code,p_app_only}=req.postDataJSON();
          if (p_code==='11111111-2222-4333-8444-555555555555') return reply(true);
          const app=appInvites.get(p_code),list=invites.get(p_code);
          return reply(p_app_only?Boolean(app&&!app.used):Boolean(list&&!list.accepted));
        }
        case 'supreme_invite_signup_available': {
          const {p_code,p_app_only}=req.postDataJSON();
          const app=appInvites.get(p_code), list=invites.get(p_code);
          return reply(p_app_only ? Boolean(app && !app.used) : Boolean(list?.mayOnboard && !list.accepted));
        }
        case 'supreme_prepare_app_signup': {
          const {p_code,p_email}=req.postDataJSON();
          const app=appInvites.get(p_code);
          if (!app || app.used || (app.email!==null && app.email!==p_email)) return reply(false);
          app.email=p_email;
          return reply(true);
        }
        case 'grocery_prepare_share_signup': {
          const { p_code, p_email } = req.postDataJSON();
          const invite=invites.get(p_code);
          if (!invite?.mayOnboard || invite.accepted || (invite.email!==null && invite.email!==p_email)) return reply(false);
          invite.email=p_email;
          return reply(true);
        }
        case 'grocery_create_invite': {
          const { p_list, p_email } = req.postDataJSON();
          if (lists.get(p_list)?.owner !== user) return reply({ code: '42501' },403);
          const code = crypto.randomUUID();
          invites.set(code,{ list: p_list, email: p_email.trim().toLowerCase() });
          return reply(code);
        }
        case 'grocery_revoke_invite': {
          const { p_list, p_code } = req.postDataJSON();
          if (lists.get(p_list)?.owner !== user || invites.get(p_code)?.list !== p_list) return reply({ code: '42501' },403);
          return reply(invites.delete(p_code));
        }
        case 'grocery_accept_invite': {
          const invitation = invites.get(req.postDataJSON().p_code);
          if (!invitation || !user || (invitation.accepted ? invitation.accepted !== user : invitation.email !== user && !(invitation.direct && invitation.email === null))) return reply({ code:'42501' },403);
          if (user!==invitation.issuer) {
            if (!member(invitation.list,user)) {
              if (invitation.role==='reader') {
                const existing=readers.get(invitation.list) ?? new Set<string>(); existing.add(user); readers.set(invitation.list,existing);
              } else lists.get(invitation.list)!.editors.add(user);
            }
            invitation.accepted=user;
          }
          return reply(invitation.list);
        }
        case 'grocery_snapshot_for': {
          const list = req.postDataJSON().p_list;
          return reply(member(list,user) ? snapshots.get(list) : null);
        }
        case 'grocery_sync_for': {
          const { p_list, p_known_revision, p_known_lists } = req.postDataJSON();
          if (!member(p_list,user)) return reply(null);
          const snapshot = snapshots.get(p_list)!;
          const known = [...lists.keys()].filter(id => member(id,user)).sort();
          const directoryChanged = p_known_lists && JSON.stringify(p_known_lists) !== JSON.stringify(known);
          const response = { ...(snapshot.revision === p_known_revision ? { revision: snapshot.revision } : { snapshot }),
            ...(directoryChanged ? { directoryChanged: true } : {}) };
          if (syncHold && syncHold.user === user && p_known_lists === null) {
            const hold = syncHold;
            syncHold = undefined;
            hold.entered();
            await hold.resumed;
          }
          return reply(response);
        }
        case 'grocery_patch_item_for':
        case 'grocery_replace_bought_for':
        case 'grocery_move_bought_for':
        case 'grocery_apply_for': {
          const data = req.postDataJSON();
          const list: string = data.p_list;
          if (!writable(list,user)) return reply({ code: '42501', message: 'No write permission' }, 403);
          let snapshot = snapshots.get(list)!;
          const op: Operation = {
            id: data.p_operation_id, kind: req.url().endsWith('/grocery_move_bought_for') ? 'move_history' : data.p_kind, name: data.p_name, generation: data.p_generation,
            before: data.p_before, beforeGeneration: data.p_before_generation, replaceBoughtGeneration: data.p_bought_generation ?? undefined, patch: data.p_patch,
            ...(data.p_quantity != null ? { details: { quantity: data.p_quantity, note: data.p_note, unit: data.p_unit }, newName: data.p_new_name ?? undefined } : {}),
          };
          const key = `${list}:${user}:${op.id}`;
          attempts.set(key, 1 + (attempts.get(key) ?? 0));
          let applied = receipts.get(key);
          if (applied === undefined) {
            const next = project(snapshot, op);
            applied = next !== snapshot;
            receipts.set(key, applied);
            snapshot = next;
            snapshots.set(list,next);
            if (applied) emit(next);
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
          const list = (topic as string).split(':').at(-1)!;
          expect(payload.config.postgres_changes[0].filter).toBe(`id=eq.${list}`);
          if (user && member(list,user)) sockets.set(socket, { topic, ref, list, user });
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
  return { connect, existingAppInvitation(){
    const code=crypto.randomUUID();appInvites.set(code,{email:null,used:false});
    return `${site}/#appInvite=${code}`;
  }, setGoogleFull(value:boolean){googleFull=value;},setGooglePause(value:boolean){googlePause=value;},setFriendUsed(user:string,used:number){friendUsed.set(user,used);}, seedLegacyAgent() {
    const id=crypto.randomUUID(),token=legacyToken();
    apiTokens.set(id,{owner:buyer,id,listId:legacy,label:'Earlier helper',role:'editor',createdAt:new Date().toISOString(),fromShare:false,limited:true,token});
    return token;
  }, seedShareAgent() {
    const id=crypto.randomUUID(),token=legacyToken();
    apiTokens.set(id,{owner:buyer,id,listId:legacy,label:'Supreme share link',role:'editor',createdAt:new Date().toISOString(),fromShare:true,limited:false,token});
    return token;
  }, refuseExport(value: boolean) { refuseExport=value; }, get snapshot() { return snapshots.get(legacy)!; }, get deleteCalls() { return deleteCalls; }, setGoogleUser(email: string) { googleAccount = email; }, get sockets() { return sockets.size; },
    get verifyCount() { return verifyCount; }, get maxAttempts() { return Math.max(0, ...attempts.values()); },
    get diagnostics() { return uploadedDiagnostics; },
    takeTraffic(user?: string) { return traffic.splice(0).filter(call => !user || call.user === user); },
    revokePeer() { lists.get(legacy)!.editors.delete(partner); },
    grantSibling(user: string) {
      const id = 'synthetic-secondary-list';
      lists.set(id, { name: 'רשימת בדיקה נוספת', owner: buyer, legacy: false, editors: new Set([user]) });
      snapshots.set(id, { id, revision: 0, items: [] });
      return () => lists.get(id)?.editors.delete(user);
    },
    missEventsFor(user: string) { missedEvents.add(user); },
    holdNextSyncFor(user: string) {
      let entered!: () => void, release!: () => void;
      const held = new Promise<void>(resolve => { entered = resolve; });
      const resumed = new Promise<void>(resolve => { release = resolve; });
      syncHold = { user, entered, resumed };
      return { held, release };
    },
    seedPurchases() {
      const snapshot = snapshots.get(legacy)!;
      snapshot.items = Array.from({ length: 80 }, (_, i) => ({
        name: `פריט נסיוני ${i + 1}`, generation: `synthetic-${i}`, active: false, removed: false,
        rank: i, quantity: 2, unit: 'each', note: 'הערת בדיקה', lastBought: i + 1,
        purchases: Array.from({ length: 5 }, (_, j) => ({ quantity: j + 1, unit: 'each', note: 'הערת בדיקה' })),
      }));
      snapshot.revision = 80;
    },
    breakNextResponse() { loseResponse = true; }, failNextCategorySave() { rejectCategorySave = true; },
    setCategoryFor(user: string, name: string, category: string) {
      const key = categoryKey(name), personal = categoryChoices.get(user) ?? new Map();
      personal.set(key, {key, name, category});
      categoryChoices.set(user, personal);
    } };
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
    await expect(page.getByRole('alert')).toContainText('הקישור פג');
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
  await expect(page.getByText('רשימה משותפת', { exact: true })).toHaveCount(0);
  await expect(page.locator('.topbar .device')).toHaveCount(0);
  const activePanel=(await page.locator('.shopping').boundingBox())!;
  const historyPanel=(await page.locator('.history').boundingBox())!;
  expect(activePanel.width).toBe(historyPanel.width);
  expect(activePanel.x).toBe(historyPanel.x);
  expect(historyPanel.y).toBeGreaterThanOrEqual(activePanel.y+activePanel.height);
  if (testInfo.project.name === 'Android emulation') await page.screenshot({ path: testInfo.outputPath('shared-android.png') });
  else await page.screenshot({ path: testInfo.outputPath('shared-desktop.png') });
  await openSettings(page);
  await page.getByRole('button', { name: 'יציאה' }).click();
  await expect(page.getByRole('heading', { name: 'כניסה', exact: true })).toBeVisible();
  const logo = page.locator('img.brand-icon');
  await expect.poll(() => logo.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('.topbar .device')).toHaveCount(0);
  const googleLogo = page.getByRole('button', { name: /Google/ }).locator('img');
  await expect.poll(() => googleLogo.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('.signin-login h1')).toHaveCSS('text-align', 'center');
  await expect(page.locator('#auth-email')).toHaveCSS('text-align', 'right');
  if (testInfo.project.name === 'Android emulation') {
    await page.setViewportSize({ width: 320, height: 760 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.screenshot({ path: testInfo.outputPath('login-android.png') });
  }
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('supreme:')))).toEqual([]);
});

test('login makes invitation-only access clear and treats an expected signup denial as guidance', async ({page,context,isMobile},testInfo)=>{
  const backend=server();
  await backend.connect(context);
  if(isMobile) await page.setViewportSize({width:320,height:780});
  await page.goto(site);
  await expect(page.getByText('כניסה בהזמנה בלבד.',{exact:true})).toBeVisible();
  await page.locator('.signin-login').screenshot({path:testInfo.outputPath(isMobile?'invite-only-start-android.png':'invite-only-start-desktop.png')});
  await page.evaluate(()=>sessionStorage.setItem('supreme:google-attempt:v1',String(Date.now())));
  const params=new URLSearchParams({error:'server_error',error_description:'This app requires an invitation and an available account slot.'});
  await page.goto(`${site}/?${params}`);
  await expect(page.getByRole('status')).toContainText('פותחים את קישור ההזמנה כדי להצטרף.');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(()=>new URL(page.url()).search).toBe('');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
  await page.locator('.signin-login').screenshot({path:testInfo.outputPath(isMobile?'invite-only-denied-android.png':'invite-only-denied-desktop.png')});
  await page.evaluate(()=>sessionStorage.setItem('supreme:google-attempt:v1',String(Date.now())));
  await page.goto(`${site}/?error=server_error&error_description=another+temporary+failure`);
  await expect(page.getByRole('alert')).toContainText('לא הצלחנו להיכנס עם Google.');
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
    await expect(teammate.getByRole('listbox').getByRole('option').first()).toContainText('ברשימה');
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
  await expect(page.getByRole('button', { name: 'יציאה', includeHidden: true })).toBeEnabled();
  await context.setOffline(true);
  await expect(page.locator('.sync-message')).toBeVisible();
  await expect(page.locator('.topbar .device')).toHaveCount(0);
  await edit(page, 'אורז', '3', 'בסמטי');
  await buy(page, 'אורז').click();
  await expect(page.getByRole('button', { name: 'החזרת אורז לרשימה' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'יציאה', includeHidden: true })).toBeDisabled();
  expect(backend.snapshot.items[0].active).toBe(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'החזרת אורז לרשימה' })).toBeVisible();
  backend.breakNextResponse();
  await context.setOffline(false);
  await expect.poll(() => backend.snapshot.items[0].purchases).toEqual([{ quantity: 3, note: 'בסמטי' }]);
  await expect(page.getByRole('button', { name: 'יציאה', includeHidden: true })).toBeEnabled();
  expect(backend.maxAttempts).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'החזרת אורז לרשימה' }).click();
  await expect(row(page, 'אורז, כמות 3')).toContainText('בסמטי');
});

test('history row short tap edits without restoring, plus restores, and rename and kg sync', async ({ context, isMobile, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  await add(page, 'תפוזים');
  if (isMobile) await editTarget(page, 'תפוזים').tap();
  else await editTarget(page, 'תפוזים').click();
  const name = page.locator('.editor').getByLabel('שם הפריט', { exact: true });
  await name.fill('תפוזים לסחיטה');
  await expect(page.getByRole('button', { name: 'יח׳' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'ק״ג' }).click();
  await page.getByLabel('כמות', { exact: true }).fill('0.5');
  await page.getByLabel('הערה', { exact: true }).fill('טריים');
  await page.getByRole('button', { name: 'שמירה' }).click();
  const newName = 'תפוזים לסחיטה';
  await expect(row(page, `${newName}, כמות 0.5 ק״ג`)).toContainText('טריים');
  await buy(page, newName).click();
  if (isMobile) await editTarget(page, newName).tap();
  else await editTarget(page, newName).click();
  await expect(buy(page, newName)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ק״ג' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('כמות', { exact: true })).toHaveValue('0.5');
  if (testInfo.project.name === 'Android emulation') await page.locator('.history').screenshot({ path: testInfo.outputPath('history-edit-android.png') });
  await name.fill('תפוזים למיץ');
  await page.getByLabel('כמות', { exact: true }).fill('0.8');
  await page.getByLabel('הערה', { exact: true }).fill('גדולים');
  await page.getByRole('button', { name: 'שמירה' }).click();
  const restoreThroughName = page.getByRole('button', { name: 'החזרת תפוזים למיץ לרשימה' });
  if (isMobile) await restoreThroughName.tap();
  else await restoreThroughName.click();
  await expect(row(page, 'תפוזים למיץ, כמות 0.8 ק״ג')).toContainText('גדולים');
  await expect.poll(() => backend.snapshot.items.find(item => item.name === 'תפוזים למיץ')?.active).toBe(true);
  expect(backend.snapshot.items.find(item => item.name === 'תפוזים למיץ')?.purchases).toEqual([{ quantity: .5, note: 'טריים', unit: 'kg' }]);
});

test('tap the row to edit; checkbox buys and X removes only from its section', async ({ context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  const shopping = page.getByRole('region', { name: 'לקנייה', exact: true });
  const bought = page.getByRole('region', { name: 'נקנה', exact: true });
  await expect(bought).not.toContainText('אין כרגע פריטים להחזרה');
  await add(page, 'גבינה');
  await add(page, 'ביצה');
  if (isMobile) await page.setViewportSize({ width: 320, height: 790 });
  const name = shopping.getByText('גבינה', { exact: true });
  await expect.poll(async () => (await name.boundingBox())?.height ?? Infinity).toBeLessThan(30);
  if (isMobile) await name.tap(); else await name.click();
  await expect(page.getByRole('form', { name: 'עריכת גבינה' })).toBeVisible();
  await expect(bought.getByRole('button', { name: 'החזרת גבינה לרשימה' })).toHaveCount(0);
  await buy(page, 'גבינה').click();
  const restore = bought.getByRole('button', { name: 'החזרת גבינה לרשימה' });
  await expect(restore).toBeVisible();
  await bought.getByRole('button', { name: 'עריכת גבינה', exact: true }).click();
  await page.locator('.editor').getByLabel('שם הפריט', { exact: true }).fill('ביצה');
  await expect(page.getByText('השם הזה כבר ברשימה.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'שמירה' })).toBeDisabled();
  await restore.click();
  await expect(restore).toHaveCount(0);
  await shopping.getByRole('button', { name: 'הסר גבינה', exact: true }).click();
  await expect(restore).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => backend.snapshot.items.find(item => item.name === 'גבינה')?.purchases.length).toBe(1);
  await expect.poll(async () => (await shopping.getByText('ביצה', { exact: true }).boundingBox())?.height ?? Infinity).toBeLessThan(30);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath(isMobile ? 'item-actions-mobile.png' : 'item-actions-desktop.png'), fullPage: true });
  await bought.getByRole('button', { name: 'הסר גבינה', exact: true }).click();
  await expect(restore).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => backend.snapshot.items.some(item => item.name === 'גבינה')).toBe(false);
  await add(page, 'גבינה');
  await expect(row(page, 'גבינה, כמות 1')).toBeVisible();
  await expect.poll(() => backend.snapshot.items.find(item => item.name === 'גבינה')?.purchases).toEqual([]);
});

test('Hebrew singular and plural trigger a warning; extending a name stays separate', async ({ context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(entry(page)).toBeVisible();
  await add(page, 'בננה');
  await add(page, 'בננות');
  const decision = page.getByRole('dialog');
  await expect(decision).toContainText('כבר יש ברשימה פריט בשם בננה');
  await decision.screenshot({ path: testInfo.outputPath(isMobile?'duplicate-android.png':'duplicate-desktop.png') });
  await decision.getByRole('button', { name: 'מעבר לפריט' }).click();
  await expect(row(page, 'בננה, כמות 1 ק״ג')).toBeFocused();
  await expect(row(page, 'בננות, כמות 1 ק״ג')).toHaveCount(0);
  await add(page, 'בננות');
  await decision.getByRole('button', { name: 'הוספה בנפרד' }).click();
  await expect(row(page, 'בננות, כמות 1 ק״ג')).toBeVisible();
  await add(page, 'עגבניות');
  await add(page, 'עגבניות שרי');
  await expect(decision).not.toBeVisible();
  await expect(row(page, 'עגבניות שרי, כמות 1 ק״ג')).toBeVisible();
  await expect(row(page, 'עגבניות, כמות 1 ק״ג')).toBeVisible();
});


test('opening and closing rename and item editor stays aligned', async ({context,page,isMobile},testInfo) => {
  const backend=server();
  await backend.connect(context);
  if(isMobile)await page.setViewportSize({width:320,height:790});
  await login(page,buyer);
  await add(page,'בננה');
  await add(page,'חלב');
  const pencil=page.getByRole('button',{name:'עריכת חלב',exact:true});
  await pencil.click();
  const form=page.getByRole('form',{name:'עריכת חלב'});
  await expect(pencil).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'חזרה', exact:true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'הסר חלב', exact:true })).toHaveCount(0);
  await expect(form.getByLabel('כמות',{exact:true})).toBeFocused();
  await page.locator('[data-sort-item="חלב"]').screenshot({path:testInfo.outputPath(isMobile?'single-remove-android.png':'single-remove-desktop.png')});
  await form.getByLabel('שם הפריט',{exact:true}).fill('בננות');
  await form.getByRole('button',{name:'שמירה',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'שם דומה כבר ברשימה'});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('לשמור בשם בננות');
  await dialog.screenshot({path:testInfo.outputPath(isMobile?'ui-rename-android.png':'ui-rename-desktop.png')});
  await dialog.getByRole('button',{name:'חזרה לעריכה'}).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button',{name:'חזרה',exact:true}).click();
  await expect(editTarget(page, 'חלב')).toBeFocused();
  await expect(form).toHaveCount(0);
  await openSettings(page);
  await expect(page.getByText('יומן תקלות',{exact:true})).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
});

test('diagnostic buffer keeps sanitized operation outcomes without exposing a panel', async ({ page, context }) => {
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
  await expect.poll(() => page.evaluate(account => JSON.parse(localStorage.getItem(`supreme-diagnostics:v2:account:${encodeURIComponent(account)}`) ?? '{}').rows?.filter((row: { event: string, outcome: string }) => row.event === 'list.write' && row.outcome === 'applied').length, buyer)).toBe(2);
  await openSettings(page);
  await expect(page.getByText('יומן תקלות', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'הורדת יומן' })).toHaveCount(0);
  const json = await page.evaluate(account => localStorage.getItem(`supreme-diagnostics:v2:account:${encodeURIComponent(account)}`) ?? '{}', buyer);
  for (const literal of [name, note, buyer, 'test-buyer', 'refresh:']) expect(json).not.toContain(literal);
  expect(JSON.parse(json).rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'auth.link_callback', outcome: 'ok' }),
    expect.objectContaining({ event: 'list.write', outcome: 'applied', action: 'edit', operationId: expect.any(String) }),
  ]));
});

test('English covers sign-in, list status and sign-out without losing the preference', async ({ context, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await page.goto(site);
  await page.getByRole('button', { name: 'Switch to English' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('button', { name: 'Continue with Google' }).locator('img')).toBeVisible();
  await expect(page.locator('.signin-login h1')).toHaveCSS('text-align', 'center');
  await expect(page.locator('#auth-email')).toHaveCSS('text-align', 'left');
  if (testInfo.project.name === 'Desktop Chrome') await page.screenshot({ path: testInfo.outputPath('login-desktop-en.png') });
  await expect(page.getByText('Diagnostics', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download log' })).toHaveCount(0);
  await page.getByLabel('Email address').fill(buyer);
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(page.getByText(/Open it on this device in this browser/)).toBeVisible();
  await page.goto(`${site}/?code=test-${buyer}`);
  await expect(page.getByRole('heading', { name: 'Shopping list' })).toBeVisible();
  await expect(page.locator('.topbar .device')).toHaveCount(0);
  await expect(page.getByText('Shared list', { exact: true })).toHaveCount(0);
  await expect(page.getByText('The list is empty')).toBeVisible();
  await openSettings(page);
  await expect(page.locator('.signed-in')).toHaveText('Hi, Tom');
  await expect(page.locator('.compact-stage-note')).toHaveText('Staging');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('owner creates and switches lists, shares with one verified Google account, and hides other lists', async ({ browser, context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await expect(page.getByRole('heading', { name: 'רשימת הקניות', exact: true })).toBeVisible();
  await add(page, 'Legacy carrots');
  await expect.poll(() => backend.snapshot.items.some(item => item.name === 'Legacy carrots')).toBe(true);
  await expect(page.locator('.topbar .stage-label')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'רשימה נוכחית', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'רשימה חדשה', exact: true }).click();
  const createDialog=page.getByRole('dialog',{name:'רשימה חדשה',exact:true});
  await expect(createDialog).toBeVisible();
  await expect.poll(()=>createDialog.evaluate(el=>el.matches(':modal'))).toBe(true);
  await expect(page.locator('.compact-shell')).toBeVisible();
  await createDialog.getByRole('button', { name: 'ביטול', exact: true }).click();
  await expect(createDialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'רשימת הקניות', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'רשימה חדשה', exact: true }).click();
  await createDialog.screenshot({ path: testInfo.outputPath(isMobile?'ui-create-android.png':'ui-create-desktop.png') });
  await createDialog.getByLabel('שם הרשימה', { exact: true }).fill('Saturday Market');
  await createDialog.getByRole('button', { name: 'יצירת רשימה', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Saturday Market', exact: true })).toBeVisible();
  await expect(page.locator('[data-sort-item="Legacy carrots"]')).toHaveCount(0);
  await add(page, 'Pears');
  await expect(page.locator('[data-sort-item="Pears"]')).toBeVisible();
  await context.grantPermissions(['clipboard-read','clipboard-write'], {origin:site});
  const share = page.getByRole('button', { name: 'העתקת קישור לשיתוף', exact: true });
  await share.click();
  await page.getByRole('button',{name:'העתקת קישור',exact:true}).click();
  const copied=page.getByRole('dialog',{name:'הקישור הועתק'});
  await expect(copied.locator('p')).toHaveCount(0);
  await expect(copied.getByRole('button',{name:'סגירה'})).toBeFocused();
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 790 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const brand = (await page.locator('.brand').boundingBox())!;
    const actions = (await page.locator('.compact-top-menu').boundingBox())!;
    expect(actions.x + actions.width).toBeLessThanOrEqual(brand.x);
    await page.screenshot({ path: testInfo.outputPath('share-popup-android.png') });
  }
  const link = await page.evaluate(()=>navigator.clipboard.readText());
  await expect(page.getByLabel('כתובת המייל של המוזמן')).toHaveCount(0);
  await expect(page.getByLabel('קישור הזמנה',{exact:true})).toHaveCount(0);
  if(!isMobile) await page.screenshot({path:testInfo.outputPath('share-popup-desktop.png')});
  await expect(page.getByRole('button',{name:'ביטול ההזמנה'})).toHaveCount(0);
  await copied.getByRole('button',{name:'סגירה'}).click();
  await expect(copied).toHaveCount(0);
  await expect(share).toBeFocused();
  expect(new URL(link).search).toBe('');
  expect(new URL(link).hash).toMatch(/^#invite=[a-f0-9-]+$/);
  expect(link).not.toContain(relative);
  const unwanted = await browser.newContext();
  const invited = await browser.newContext();
  try {
    await backend.connect(unwanted); await backend.connect(invited);
    await installGoogleInviteFixture(invited);
    const friend = await invited.newPage();
    await friend.goto(link);
    await expect(friend.getByRole('heading',{name:'הזמנה לרשימת קניות',exact:true})).toBeVisible();
    expect(new URL(friend.url()).hash).toBe('');
    const continueGoogle = friend.getByRole('button', {name:'המשך עם Google',exact:true});
    await expect(continueGoogle).toBeVisible();
    await expect(friend.getByRole('textbox')).toHaveCount(0);
    await friend.locator('.signin').screenshot({ path: testInfo.outputPath(isMobile?'ui-signup-android.png':'ui-signup-desktop.png') });
    await continueGoogle.click();
    await expect(friend.getByRole('heading', { name: 'Saturday Market', exact: true })).toBeVisible();
    await expect(friend.locator('.signed-in')).toContainText(relative);
    await expect(friend.locator('[data-sort-item="Pears"]')).toBeVisible();
    await expect(friend.locator('[data-sort-item="Legacy carrots"]')).toHaveCount(0);
    await expect(friend.getByRole('button', { name: 'העתקת קישור לשיתוף', exact: true })).toBeVisible();
    const wrong = await unwanted.newPage();
    await login(wrong, outsider);
    await wrong.goto(link);
    await wrong.getByRole('button', { name: 'הצטרפות לרשימה' }).click();
    await expect(wrong.getByRole('alert')).toContainText('ההזמנה לא זמינה');
    await expect(wrong.locator('[data-sort-item="Pears"]')).toHaveCount(0);
    await add(friend, 'Yogurt');
    await expect(page.locator('[data-sort-item="Yogurt"]')).toBeVisible();
    await page.getByRole('combobox', { name: 'רשימה נוכחית', exact: true }).selectOption({ label: 'רשימת הקניות' });
    await expect(page.locator('[data-sort-item="Legacy carrots"]')).toBeVisible();
    await expect(page.locator('[data-sort-item="Yogurt"]')).toHaveCount(0);
    await page.getByRole('combobox', { name: 'רשימה נוכחית', exact: true }).selectOption({ label: 'Saturday Market' });
    await expect(page.locator('[data-sort-item="Yogurt"]')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Saturday Market', exact: true })).toBeVisible();
    await share.click();
    await page.getByRole('button',{name:'העתקת קישור',exact:true}).click();
    await expect(copied).toBeVisible();
    await page.bringToFront();
    await expect(copied.getByRole('button',{name:'סגירה',exact:true})).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(copied).toHaveCount(0);
    await expect(share).toBeFocused();
  } finally { await unwanted.close(); await invited.close(); }
});

test('one share popup links a person or an AI agent once and manages past access', async ({browser,context,page,isMobile}, testInfo) => {
  const backend=server();
  await backend.connect(context);
  await login(page,buyer);
  if(isMobile)await page.setViewportSize({width:320,height:790});
  await expect(entry(page)).toBeVisible();
  await openSettings(page);
  await expect(page.getByText('חיבור לסוכן',{exact:true})).toHaveCount(0);
  const settings=page.getByRole('dialog',{name:'הגדרות חשבון'});
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  const listShare=page.getByRole('button',{name:'העתקת קישור לשיתוף',exact:true});
  const popup=page.getByRole('dialog',{name:'שיתוף',exact:true});
  const shareDone=page.getByRole('dialog',{name:'הקישור הועתק',exact:true});
  backend.seedLegacyAgent();
  backend.seedShareAgent();
  async function copy(role:'editor'|'reader') {
    await listShare.click();
    const access=popup.getByRole('combobox',{name:'הרשאה',exact:true});
    await expect(access).toHaveValue('editor');
    await expect(access.locator('option')).toHaveCount(2);
    await access.selectOption(role);
    await popup.getByRole('button',{name:'העתקת קישור',exact:true}).click();
    await expect(shareDone.getByRole('heading')).toHaveText('הקישור הועתק');
    await expect(shareDone.locator('p')).toHaveCount(0);
    if(role==='editor') await page.screenshot({path:testInfo.outputPath('unified-share-copied-he.png')});
    const clipboard=await page.evaluate(()=>navigator.clipboard.readText());
    expect(clipboard).toMatch(new RegExp(`^${site.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}/#invite=[a-f0-9-]+$`));
    expect(clipboard).not.toContain('sup_v1_');
    await shareDone.getByRole('button',{name:'סגירה',exact:true}).click();
    return new URL(clipboard);
  }
  const readerLink=await copy('reader');
  const humanLink=await copy('editor');
  const peerContext=await browser.newContext();
  try {
    await backend.connect(peerContext);
    const peer=await peerContext.newPage();
    await login(peer,outsider);
    await peer.goto(humanLink.href);
    await peer.getByRole('button',{name:'הצטרפות לרשימה',exact:true}).click();
    await expect(entry(peer)).toBeVisible();
    await expect(peer.getByText('רמת הרשאה: עורך',{exact:true})).toHaveCount(0);
  } finally { await peerContext.close(); }
  expect(readerLink.hash).toMatch(/^#invite=/);
  const unused=await copy('reader');
  await listShare.click();
  await page.screenshot({path:testInfo.outputPath('unified-share-popup-he.png')});
  await popup.getByRole('tab',{name:'סוכן'}).click();
  await expect(popup.getByText('http://localhost:4174/api/mcp',{exact:true})).toBeVisible();
  await expect(popup.getByRole('link',{name:'עזרה לסוכני AI'})).toHaveAttribute('href','/agent.html');
  const active=popup.locator('.share-list');
  await expect(active.getByText('Earlier helper',{exact:true})).toBeVisible();
  await expect(active.getByText('סוכן AI',{exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('unified-share-management-he.png')});
  await popup.getByRole('button',{name:'ביטול קישור קורא',exact:true}).click();
  await expect(popup.getByRole('status')).toContainText('הקישור בוטל');
  await active.getByRole('button',{name:'ניתוק סוכן AI',exact:true}).click();
  await expect(popup.getByRole('status')).toContainText('החיבור נותק');
});

test('purchase uses the app logo check without changing the unchecked or bought states', async ({context,page,isMobile},testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page,buyer);
  await add(page,'אפרסק לבדיקה');
  const button = buy(page,'אפרסק לבדיקה');
  const check = button.locator('.brand-check');
  const source = readFileSync(new URL('../src/supreme-mark.svg',import.meta.url),'utf8');
  const geometry = source.match(/<path d="([^"]+)" fill="none"/u)?.[1];
  expect(geometry).toBeTruthy();
  await expect(check.locator('path')).toHaveAttribute('d',geometry!);
  await expect(check).toHaveCSS('opacity','0');
  const item = row(page,'אפרסק לבדיקה, כמות 1 ק״ג');
  await item.screenshot({path:testInfo.outputPath('purchase-unchecked.png')});
  if (!isMobile) {
    await button.hover();
    await expect(check).toHaveCSS('opacity','1');
    await expect(check).toHaveCSS('color','rgb(21, 67, 55)');
    await item.screenshot({path:testInfo.outputPath('purchase-branded-check.png')});
    await page.mouse.move(0,0);
    await page.keyboard.press('Tab');
    await button.focus();
    await expect(button).toBeFocused();
    await expect(check).toHaveCSS('opacity','1');
    await page.keyboard.press('Enter');
  } else {
    await button.tap();
  }
  await expect(button).toHaveCount(0);
  await expect(page.getByRole('button',{name:'החזרת אפרסק לבדיקה לרשימה',exact:true})).toBeVisible();
});

test('a tick fades the row for one short beat before it drops to bought', async ({context,page},testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page,buyer);
  await add(page,'אגס לבדיקה');
  const button = buy(page,'אגס לבדיקה');
  await button.click();
  const fading = page.locator('.active-list .item.buying');
  await expect(fading).toHaveCount(1);
  await expect.poll(()=>fading.evaluate(el=>Number(getComputedStyle(el).opacity))).toBeLessThan(1);
  await page.screenshot({path:testInfo.outputPath('buy-fade.png')});
  await expect(button).toHaveCount(0);
  await expect(page.getByRole('button',{name:'החזרת אגס לבדיקה לרשימה',exact:true})).toBeVisible();
});

test('only the owner can confirm list deletion, and members can create after the last list goes', async ({ browser, context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  if (isMobile) await page.setViewportSize({ width: 320, height: 790 });
  await login(page,buyer);
  const editor = await browser.newContext();
  try {
    await backend.connect(editor);
    const peer = await editor.newPage();
    await login(peer,partner);
    await expect(entry(peer)).toBeVisible();
    await expect(peer.getByRole('button',{name:'מחיקת רשימה',exact:true})).toHaveCount(0);
    const controls = page.getByRole('region',{name:'רשימות הקניות שלך'});
    await expect(controls).toBeVisible();
    await expect(page.locator('.hero')).toHaveCount(0);
    expect((await entry(page).boundingBox())!.y).toBeGreaterThanOrEqual((await controls.boundingBox())!.y);
    await add(page,'אפרסק');
    await buy(page,'אפרסק').click();
    await add(page,'מלפפון');
    await expect.poll(()=>backend.snapshot.items.length).toBe(2);
    await expect.poll(()=> page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({path:testInfo.outputPath(isMobile?'compact-mobile.png':'compact-desktop.png'),fullPage:true});
    await controls.getByRole('button',{name:'מחיקת רשימה',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'למחוק את הרשימה?'});
    await expect(dialog).toContainText('רשימת הקניות');
    await expect(dialog).toContainText('כולל מה שנקנה');
    await expect(dialog.getByRole('button',{name:'ביטול',exact:true})).toBeFocused();
    await page.screenshot({path:testInfo.outputPath(isMobile?'delete-list-mobile.png':'delete-list-desktop.png')});
    await dialog.getByRole('button',{name:'ביטול',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    expect(backend.deleteCalls).toBe(0);
    await controls.getByRole('button',{name:'מחיקת רשימה',exact:true}).click();
    await dialog.getByRole('button',{name:'מחיקת רשימה',exact:true}).click();
    await expect(page.getByRole('heading',{name:'עוד אין רשימות'})).toBeVisible();
    await expect(page.locator('.empty-directory-status .brand-check')).toBeVisible();
    const checkPath = await page.locator('.empty-directory-status .brand-check path').getAttribute('d');
    await expect(page.locator('.empty-directory-icon svg path').last()).toHaveAttribute('d',checkPath!);
    await page.locator('.empty-directory').screenshot({path:testInfo.outputPath(isMobile?'empty-after-delete-android.png':'empty-after-delete-desktop.png')});
    expect(backend.deleteCalls).toBe(1);
    await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('supreme:shared:')))).toEqual([]);
    // Another device refreshes its own directory and can't access the deleted data.
    await peer.reload();
    await expect(peer.getByRole('heading',{name:'עוד אין רשימות'})).toBeVisible();
    if(isMobile) await peer.setViewportSize({width:320,height:790});
    await expect.poll(()=>peer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
    await peer.locator('.empty-directory').screenshot({path:testInfo.outputPath(isMobile?'empty-android.png':'empty-desktop.png')});
    await expect(entry(peer)).toHaveCount(0);
    await peer.getByRole('button',{name:'רשימה חדשה'}).click();
    await peer.getByLabel('שם הרשימה',{exact:true}).fill('New private list');
    await peer.getByRole('button',{name:'יצירת רשימה'}).click();
    await expect(peer.getByRole('heading',{name:'New private list'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'עוד אין רשימות'})).toBeVisible();
    await page.locator('.empty-directory').screenshot({path:testInfo.outputPath(isMobile?'empty-after-delete-android.png':'empty-after-delete-desktop.png')});
  } finally { await editor.close(); }
});

test('touch drag or keyboard reorders the same list across browsers and persists', async ({ browser, context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  const second = await browser.newContext();
  try {
    await backend.connect(second);
    const friend = await second.newPage();
    await login(page, buyer);
    await login(friend, partner);
    await useManualOrder(page);await useManualOrder(friend);
    for (const name of ['Cheese','Bread','Apples']) await add(page, name);
    const active = (tab: Page) => tab.locator('.active-list .item-name');
    await expect(active(friend)).toHaveText(['Apples','Bread','Cheese']);
    const cheese=page.getByRole('button',{name:'עריכת Cheese',exact:true});
    if(isMobile){
      const source=(await cheese.boundingBox())!,anchor=(await page.locator('[data-sort-item="Apples"]').boundingBox())!;
      const x=Math.round(source.x+source.width/2),y=Math.round(source.y+source.height/2),endY=Math.round(anchor.y+anchor.height/4);
      const session=await context.newCDPSession(page);
      try{
        await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        await expect(page.locator('.drag-ghost')).toHaveText('Cheese');
        for(let i=1;i<=7;i++) await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:Math.round(y+(endY-y)*i/7)}]});
        await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }finally{await session.detach();}
    }else await cheese.press('Alt+Home');
    await expect(active(page)).toHaveText(['Cheese','Apples','Bread']);
    await expect(active(friend)).toHaveText(['Cheese','Apples','Bread']);
    await sortMenu(page).click();
    await page.getByRole('button', { name:'מיון לפי א-ב', exact:true }).click();
    await expect(active(page)).toHaveText(['Apples','Bread','Cheese']);
    await expect(active(friend)).toHaveText(['Cheese','Apples','Bread']);
    await sortMenu(page).click();
    await page.getByRole('button', { name:'לפי הסדר הידני', exact:true }).click();
    await expect(active(page)).toHaveText(['Cheese','Apples','Bread']);
    if (isMobile) await page.screenshot({ path: testInfo.outputPath('touch-order-android.png') });
    await friend.reload();await useManualOrder(friend);
    await expect(active(friend)).toHaveText(['Cheese','Apples','Bread']);
    await context.setOffline(true);
    await page.getByRole('button', { name: 'עריכת Bread', exact: true }).press('Alt+Home');
    await expect(active(page)).toHaveText(['Bread','Cheese','Apples']);
    await expect(active(friend)).toHaveText(['Cheese','Apples','Bread']);
    await context.setOffline(false);
    await expect(active(friend)).toHaveText(['Bread','Cheese','Apples']);
    await add(friend,'Dates');
    await expect(active(page)).toHaveText(['Dates','Bread','Cheese','Apples']);
    await page.getByRole('button', {name:'סימון Apples כנקנה',exact:true}).click();
    await page.getByRole('button', {name:'סימון Cheese כנקנה',exact:true}).click();
    await expect(page.locator('.history-list .item-name')).toHaveText(['Cheese','Apples']);
  } finally { await second.close(); }
});


for (const kind of ['appInvite', 'invite']) test(`invite still opens with restricted browser features: ${kind}`, async ({page, context}, testInfo) => {
  await server().connect(context);
  await installGoogleInviteFixture(context);
  await context.addInitScript(() => {
    History.prototype.replaceState = () => { throw new DOMException('URL cleanup denied', 'SecurityError'); };
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'supreme:invite:v1' && new URL(location.href).searchParams.has('noStorage')) throw new DOMException('Session storage denied', 'SecurityError');
      write.call(this, key, value);
    };
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const heading = page.getByRole('heading', {name:kind==='appInvite'?'הזמנה לסוּפְּרִים':'הזמנה לרשימת קניות',exact:true});
  const continueGoogle = page.getByRole('button', {name:'המשך עם Google',exact:true});
  const fixture = '11111111-2222-4333-8444-555555555555';
  await page.goto(`${site}/#${kind}=${fixture}`);
  await expect(heading).toBeVisible();
  await expect(continueGoogle).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('invite-landing.png')});
  expect(new URL(page.url()).hash).toContain(fixture);
  await page.goto(`${site}/?noStorage#${kind}=${fixture}`);
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(continueGoogle).toBeVisible();
  expect(new URL(page.url()).hash).toContain(fixture);
  await page.addInitScript(() => Object.defineProperty(crypto, 'subtle', {value:undefined}));
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Google לא נטען.');
  await expect(page.getByRole('button',{name:'לנסות שוב',exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});

test('list invite keeps Google-only signup, with a separate existing-account option and recovery', async ({page, context, isMobile}, testInfo) => {
  await server().connect(context);
  await installGoogleInviteFixture(context);
  if (isMobile) await page.setViewportSize({width:320,height:790});
  await page.goto(`${site}/#invite=11111111-2222-4333-8444-555555555555`);
  const form = page.locator('.signin-login');
  for(const [lang, dir, title, button] of [
    ['he','rtl','הזמנה לרשימת קניות','המשך עם Google'],
    ['en','ltr','Shopping-list invitation','Continue with Google'],
  ]) {
    if (lang==='en') await page.getByRole('button',{name:'Switch to English',exact:true}).click();
    await expect(page.locator('html')).toHaveAttribute('dir',dir);
    await expect(form.getByRole('heading',{name:title,exact:true})).toBeVisible();
    await expect(form.getByRole('button',{name:lang==='he'?'כניסה לחשבון קיים':'Sign in to an existing account',exact:true})).toBeVisible();
    await expect(form.getByRole('button')).toHaveCount(2);
    await expect(form.getByText('Diagnostics',{exact:true})).toHaveCount(0);
    await expect(page.locator('.stage-label,.app-version')).toHaveCount(0);
    await expect(form.getByRole('button',{name:button,exact:true})).toBeVisible();
    await expect(form.locator('.invite-note')).toHaveCount(0);
    await expect(form.getByRole('textbox')).toHaveCount(0);
    await expect(form.getByRole('status')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({path:testInfo.outputPath(`simple-list-invite-${lang}.png`)});
  }
  await page.addInitScript(() => Object.defineProperty(crypto, 'subtle', {value:undefined}));
  await page.reload();
  await expect(form.getByRole('heading',{name:'Shopping-list invitation',exact:true})).toBeVisible();
  await expect(form.getByRole('status')).toHaveText('Google didn’t load. Try the link in Chrome or Safari.');
  await expect(form.getByRole('button',{name:'Try again',exact:true})).toBeVisible();
});

test('a previously issued app-only Google link still admits one account and shares no list', async ({page, context, browser, isMobile}, testInfo) => {
  const backend=server();
  await backend.connect(context);
  await login(page,buyer);
  await expect(page.getByRole('heading',{name:'רשימת הקניות',exact:true})).toBeVisible();
  await add(page,'Private sample');
  const link=backend.existingAppInvitation();
  expect(new URL(link).hash).toMatch(/^#appInvite=[0-9a-f-]+$/);
  const recipient=await browser.newContext({viewport:{width:isMobile?320:1024,height:790}});
  const second=await browser.newContext();
  try {
    await backend.connect(recipient); await backend.connect(second);
    await installGoogleInviteFixture(recipient); await installGoogleInviteFixture(second);
    const friend=await recipient.newPage();
    let otp=0;
    friend.on('request',r=>{ if (new URL(r.url()).pathname.endsWith('/otp')) otp++; });
    await friend.goto(link);
    const continueGoogle = friend.getByRole('button', {name:'המשך עם Google',exact:true});
    await expect(continueGoogle).toBeVisible();
    await expect(friend.getByRole('textbox')).toHaveCount(0);
    await friend.screenshot({path:testInfo.outputPath(`app-recipient-${isMobile?'android':'desktop'}.png`)});
    await continueGoogle.click();
    await expect(friend.locator('.empty-directory')).toBeVisible();
    await expect(friend.getByRole('button',{name:'הצטרפות לרשימה'})).toHaveCount(0);
    await expect(friend.getByText('Private sample')).toHaveCount(0);
    await expect(friend.getByRole('button',{name:'הזמנה לאפליקציה',exact:true})).toHaveCount(0);
    expect(otp).toBe(0);
    const other=await second.newPage(); await other.goto(link);
    await expect(other.getByRole('heading',{name:'ההזמנה כבר לא זמינה',exact:true})).toBeVisible();
    await expect(other.getByRole('textbox')).toHaveCount(0);
  } finally {
    await second.unrouteAll({ behavior: 'wait' });
    await recipient.unrouteAll({ behavior: 'wait' });
    await second.close(); await recipient.close();
  }
});


test('a member who already brought ten friends sees the cap instead of a link', async ({page,context})=>{
  const backend=server(); await backend.connect(context); await login(page,partner);
  await expect(page.getByRole('heading',{name:'רשימת הקניות',exact:true})).toBeVisible();
  backend.setFriendUsed(partner,10);
  await openSettings(page);
  await page.getByRole('button',{name:'הזמנת חבר',exact:true}).click();
  const capped=page.getByRole('dialog',{name:'הגעת ל-10 חברים',exact:true});
  await expect(capped).toBeVisible();
  await expect(capped).toContainText('זו המכסה לכל משתמש');
  await expect(capped.getByRole('button',{name:'העתקת קישור',exact:true})).toHaveCount(0);
});

test('friend referral screens: copy, capacity, friendly pause, welcome, used link and no OTP', async ({page,context,browser,isMobile},testInfo)=>{
  const backend=server();await backend.connect(context);await login(page,partner);
  await expect(page.getByRole('heading',{name:'רשימת הקניות',exact:true})).toBeVisible();
  await openSettings(page);
  await page.getByRole('button',{name:'הזמנת חבר',exact:true}).click();
  const sender=page.getByRole('dialog',{name:'הזמנת חבר',exact:true});
  await expect(sender).toContainText('היא לא משתפת את הרשימות שלך');
  await expect(sender).toContainText('הקישור בתוקף לשנה');
  await expect(sender).toContainText('הצטרפו 0 מתוך 10.');
  await expect(sender.getByRole('button',{name:'שיתוף רשימה בנפרד',exact:true})).toBeVisible();
  await sender.screenshot({path:testInfo.outputPath('friend-invite-compose.png')});
  await sender.getByRole('button',{name:'העתקת קישור',exact:true}).click();
  const copied=page.getByRole('dialog',{name:'הקישור הועתק',exact:true});
  await expect(copied).toBeVisible();
  await expect(copied.locator('.brand-check')).toBeVisible();
  await copied.screenshot({path:testInfo.outputPath('friend-invite-copied.png')});
  const link=await page.evaluate(()=>navigator.clipboard.readText());
  expect(new URL(link).hash).toMatch(/^#appInvite=[0-9a-f-]+$/);
  const recipient=await browser.newContext({viewport:{width:isMobile?320:1024,height:790}});
  try{
    await backend.connect(recipient);await installGoogleInviteFixture(recipient);
    const friend=await recipient.newPage();let otp=0;friend.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/otp')) otp++;});
    const google=friend.getByRole('button',{name:'המשך עם Google',exact:true});
    await friend.goto(link);
    await expect(friend.getByRole('heading',{name:'הזמנה לסוּפְּרִים',exact:true})).toBeVisible();
    await expect(google).toBeVisible();
    await friend.locator('.signin-login').screenshot({path:testInfo.outputPath('friend-invite-recipient.png')});
    backend.setGoogleFull(true);
    await google.click();
    await expect(friend.getByRole('heading',{name:'העגלה שלנו מלאה',exact:true})).toBeVisible();
    await expect(google).toHaveCount(0);
    await friend.locator('.signin-login').screenshot({path:testInfo.outputPath('friend-invite-full.png')});
    await friend.getByRole('button',{name:'כניסה לחשבון קיים',exact:true}).click();
    await expect(friend.getByRole('heading',{name:'כניסה',exact:true})).toBeVisible();
    await expect(friend.locator('#auth-email')).toBeVisible();
    backend.setGoogleFull(false);
    await friend.reload();
    backend.setGooglePause(true);await google.click();
    await expect(friend.getByRole('heading',{name:'רגע לפני שממשיכים',exact:true})).toBeVisible();
    await friend.locator('.signin-login').screenshot({path:testInfo.outputPath('friend-invite-pause.png')});
    backend.setGooglePause(false);
    await friend.getByRole('button',{name:'לנסות שוב',exact:true}).click();await google.click();
    await expect(friend.getByRole('heading',{name:'ברוכים הבאים לסוּפְּרִים',exact:true})).toBeVisible();
    await expect(friend.getByRole('heading',{name:'רשימת הקניות',exact:true})).toHaveCount(0);
    await friend.locator('.empty-directory').screenshot({path:testInfo.outputPath('friend-invite-welcome.png')});
    expect(otp).toBe(0);
  } finally {await recipient.close();}
});

for (const [appOnly,registered] of [[false,false],[true,false],[false,true]]) test(`single Google button uses verified identity for ${registered?'existing account list':appOnly?'app-only':'new account list'} invite`, async ({page,context,browser,isMobile},testInfo)=>{
  const backend=server();
  if (registered) backend.setGoogleUser(partner);
  await backend.connect(context); await login(page,buyer);
  await expect(page.getByRole('heading',{name:'רשימת הקניות',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'רשימה חדשה',exact:true}).click();
  await page.getByLabel('שם הרשימה',{exact:true}).fill('Google Invite Fixture');
  await page.getByRole('button',{name:'יצירת רשימה',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Google Invite Fixture',exact:true})).toBeVisible();
  await add(page,'Only with a list invite');
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:site});
  let url: string;
  if(appOnly) url=backend.existingAppInvitation();
  else {
    await page.getByRole('button',{name:'העתקת קישור לשיתוף',exact:true}).click();
    await page.getByRole('button',{name:'העתקת קישור',exact:true}).click();
    await expect(page.getByRole('dialog', { name:'הקישור הועתק',exact:true })).toBeVisible();
    url=await page.evaluate(()=>navigator.clipboard.readText());
  }
  expect(new URL(url).hash).toMatch(appOnly ? /^#appInvite=/ : /^#invite=/);
  const friendContext=await browser.newContext({viewport:{width:isMobile?320:1024,height:790}});
  try {
    await backend.connect(friendContext);
    await installGoogleInviteFixture(friendContext);
    const friend=await friendContext.newPage();
    let otp=0; friend.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/otp'))otp++;});
    await friend.goto(url);
    const google=friend.getByRole('button',{name:'המשך עם Google',exact:true});
    await expect(google).toHaveCount(1); await expect(google).toBeVisible();
    await expect(friend.getByRole('textbox')).toHaveCount(0);
    await expect(friend.getByText('כבר יש לך חשבון?',{exact:true})).toHaveCount(0);
    await friend.screenshot({path:testInfo.outputPath(`single-google-${registered?'existing':appOnly?'app':'list'}-${isMobile?'android':'desktop'}.png`)});
    await google.click();
    if(appOnly){await expect(friend.locator('.empty-directory')).toBeVisible();await expect(friend.getByText('Only with a list invite')).toHaveCount(0);}
    else {await expect(friend.getByText('Only with a list invite')).toBeVisible();await expect(friend.getByRole('button',{name:'הצטרפות לרשימה'})).toHaveCount(0);}
    expect(otp).toBe(0);
  } finally { await friendContext.close(); }
});

test('rename to exact bought name can be canceled or confirmed without keeping the overwritten history', async ({ context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  await add(page, 'טחינה');
  await edit(page, 'טחינה', '5', 'הערה ישנה');
  await buy(page, 'טחינה').click();
  await add(page, 'קישואים');
  await expect.poll(() => backend.snapshot.items.length).toBe(2);
  await page.getByRole('button', { name: 'עריכת קישואים', exact: true }).click();
  const editor = page.getByRole('form', { name: 'עריכת קישואים' });
  await editor.getByLabel('שם הפריט', { exact: true }).fill('טחינה');
  await editor.getByLabel('כמות', { exact: true }).fill('3');
  await editor.getByLabel('הערה', { exact: true }).fill('הערה חדשה');
  const save = editor.getByRole('button', { name: 'שמירה', exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  const dialog = page.getByRole('dialog', { name: 'להחליף פריט שנקנה?' });
  await expect(dialog).toContainText('״טחינה״ כבר ב״נקנה״. להחליף בפריט הזה?');
  await page.evaluate(() => document.fonts.ready);
  await dialog.screenshot({ path: testInfo.outputPath(isMobile ? 'replace-bought-mobile.png' : 'replace-bought-desktop.png') });
  const original = structuredClone(backend.snapshot);
  await expect(dialog.getByRole('button', {name:'ביטול',exact:true})).toBeFocused();
  await (await popupBack(dialog)).click();
  await expect(dialog).toBeHidden();
  await expect(editor.getByLabel('שם הפריט', { exact: true })).toHaveValue('טחינה');
  expect(backend.snapshot).toEqual(original);
  await save.click();
  await dialog.getByRole('button', { name: 'החלפה', exact: true }).click();
  await expect(row(page, 'טחינה, כמות 3')).toContainText('הערה חדשה');
  await expect.poll(() => backend.snapshot.items.length).toBe(1);
  expect(backend.snapshot.items[0]).toMatchObject({ name: 'טחינה', active: true, quantity: 3, note: 'הערה חדשה', purchases: [], lastBought: null });
  await buy(page, 'טחינה').click();
  await expect.poll(() => backend.snapshot.items[0]?.purchases).toEqual([{ quantity: 3, note: 'הערה חדשה' }]);
});

test('bought is newest first; separate browsers preserve parked To Buy slots through restore and reload', async ({ page, context, browser }) => {
  const backend = server();
  await backend.connect(context);
  const second = await browser.newContext();
  try {
    await backend.connect(second);
    const peer = await second.newPage();
    await login(page,buyer); await login(peer,partner);
    await useManualOrder(page);await useManualOrder(peer);
    for (const name of ['Dates','Cheese','Bread','Apples']) await add(page,name);
    const active = (tab: Page) => tab.locator('.active-list .item-name');
    const bought = (tab: Page) => tab.locator('.history-list .item-name');
    await expect(active(peer)).toHaveText(['Apples','Bread','Cheese','Dates']);
    await buy(page,'Bread').click();
    await buy(page,'Cheese').click();
    await expect(bought(peer)).toHaveText(['Cheese','Bread']);
    await expect(page.locator('.history .sort-handle,.history .reorder-done,.history-sort')).toHaveCount(0);
    await add(peer,'Eggs');
    await expect(active(page)).toHaveText(['Eggs','Apples','Dates']);
    await page.getByRole('button',{name:'עריכת Dates',exact:true}).press('Alt+ArrowUp');
    await expect(active(peer)).toHaveText(['Eggs','Dates','Apples']);
    await peer.getByRole('button',{name:'החזרת Cheese לרשימה',exact:true}).click();
    await expect(active(page)).toHaveText(['Eggs','Dates','Apples','Cheese']);
    await context.setOffline(true);
    await page.getByRole('button',{name:'החזרת Bread לרשימה',exact:true}).click();
    await expect(active(page)).toHaveText(['Eggs','Dates','Apples','Bread','Cheese']);
    await page.reload();await useManualOrder(page);
    await expect(active(page)).toHaveText(['Eggs','Dates','Apples','Bread','Cheese']);
    await context.setOffline(false);
    await expect(active(peer)).toHaveText(['Eggs','Dates','Apples','Bread','Cheese']);
    await expect(bought(peer)).toHaveText([]);
  } finally { await second.close(); }
});

test('category overrides follow one user to another browser without changing a shared list or a member', async ({browser,context,page}) => {
  const backend=server(); await backend.connect(context);
  const other=await browser.newContext(); const same=await browser.newContext();
  const open = async (tab:Page) => {
    await topMenu(tab).click();await tab.getByRole('button',{name:'קטגוריות',exact:true}).click();
    const dialog=tab.getByRole('dialog',{name:'קטגוריות',exact:true});
    await dialog.getByLabel('שם הפריט',{exact:true}).fill('טחינה');
    return dialog;
  };
  try {
    await backend.connect(other);await backend.connect(same);
    const friend=await other.newPage(), mirror=await same.newPage();
    await login(page,buyer);await login(friend,partner);
    await add(page,'טחינה');await expect(row(friend,'טחינה, כמות 1')).toBeVisible();
    const original=structuredClone(backend.snapshot);
    const inlineIcon=(tab:Page) => row(tab,'טחינה, כמות 1').locator('.item-category-icon svg');
    await expect(inlineIcon(friend)).toHaveAttribute('data-category','pantry');
    await editTarget(page,'טחינה').click();
    const owner=page.getByRole('form',{name:'עריכת טחינה',exact:true});
    await owner.getByRole('combobox',{name:'קטגוריה',exact:true}).selectOption('snacks');
    backend.failNextCategorySave();
    await owner.getByRole('button',{name:'שמירה',exact:true}).click();
    await expect(owner.getByRole('alert')).toContainText('הקטגוריה לא נשמרה');
    await expect(inlineIcon(page)).toHaveAttribute('data-category','pantry');
    expect(backend.snapshot).toEqual(original);
    await owner.getByRole('button',{name:'שמירה',exact:true}).click();
    await expect(owner).toHaveCount(0);
    await expect(inlineIcon(page)).toHaveAttribute('data-category','snacks');
    await login(mirror,buyer);
    await expect(inlineIcon(mirror)).toHaveAttribute('data-category','snacks');
    await expect(inlineIcon(friend)).toHaveAttribute('data-category','pantry');
    const secondBrowser=await open(mirror);
    await expect(secondBrowser.locator('.category-result')).toContainText('חטיפים ומתוקים');
    const member=await open(friend);
    await expect(member.locator('.category-result')).toContainText('מזווה ובישול');
    await expect(member.locator('.category-result')).toContainText('אוטומטי');
    await secondBrowser.getByRole('button',{name:'הסרת שיוך אישי',exact:true}).click();
    await expect(secondBrowser.locator('.category-result')).toContainText('מזווה ובישול');
    expect(backend.snapshot).toEqual(original);
  } finally { await other.close();await same.close(); }
});

test('already saved rows classify without writes and a persisted override still wins', async ({browser,context,page,isMobile},testInfo) => {
  const backend=server();
  const prepared=[
    ['סבון גוף לנשים','לעור רגיש','care'],['סבון גוף לגברים','בקבוק קטן','care'],
    ['חיתולים לרונה','מידה 4','care'],['סקוצ׳ים','לשטיפת כלים','cleaning'],
    ['חיתולים לכלבים','','care'],['חיתולים למחסן','','care'],
  ];
  backend.snapshot.revision=31;
  backend.snapshot.items=prepared.map(([name,note],i)=>({name,note,quantity:1,unit:'each',active:true,removed:false,generation:`old-row-${i}`,rank:100-i,lastBought:null,purchases:[]}));
  const saved=structuredClone(backend.snapshot);
  const second=await browser.newContext({ viewport:{width:isMobile?390:1280,height:850} });
  await backend.connect(context);await backend.connect(second);
  if(isMobile) await page.setViewportSize({width:390,height:850});
  const icon=(tab:Page,name:string)=>row(tab,`${name}, כמות 1`).locator('svg[data-category]');
  const check=async(tab:Page,personal=false)=>{
    for(const [name,note,department] of prepared){
      await expect(icon(tab,name)).toHaveAttribute('data-category',personal&&name===prepared[0][0]?'unknown':department);
      if(note) await expect(row(tab,`${name}, כמות 1`).locator('.item-note')).toHaveText(note);
    }
    expect(backend.snapshot).toEqual(saved);
  };
  try {
    await login(page,buyer);await check(page);
    await sortMenu(page).click();await page.getByRole('button',{name:'לפי קטגוריות',exact:true}).click();
    const names=page.locator('.active-list .item-name');
    await expect(names).toHaveText([prepared[3],prepared[0],prepared[1],prepared[2],prepared[4],prepared[5]].map(([name])=>name));
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:testInfo.outputPath('existing-rows.png'),animations:'disabled'});
    await page.reload();await check(page);
    await topMenu(page).click();await page.getByRole('button',{name:'קטגוריות',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'קטגוריות',exact:true});
    await dialog.getByLabel('שם הפריט',{exact:true}).fill(prepared[0][0]);
    await dialog.getByLabel('קטגוריה אישית',{exact:true}).selectOption('unknown');
    await dialog.getByRole('button',{name:'שמירת שיוך אישי',exact:true}).click();
    await expect(dialog.locator('.category-result')).toHaveAttribute('data-source','personal');
    await (await popupBack(dialog)).click();
    await check(page,true);
    const fresh=await second.newPage();await login(fresh,buyer);await check(fresh,true);
    await fresh.reload();await check(fresh,true);
  } finally {await second.close();}
});

test('two editors merge separate fields and reject an offline same-field edit after reload', async ({ browser, context, page }, testInfo) => {
  const backend = server();
  const partnerContext = await browser.newContext();
  try {
    await backend.connect(context);
    await backend.connect(partnerContext);
    const teammate = await partnerContext.newPage();
    await login(page, buyer);
    await login(teammate, partner);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const name = 'תפוחים לבדיקה';
    const quantity = (p: Page) => p.getByLabel('כמות', { exact: true });
    const note = (p: Page) => p.getByLabel('הערה', { exact: true });
    const save = (p: Page) => p.getByRole('button', { name: 'שמירה', exact: true }).click();
    await add(page, name);
    await expect(editTarget(teammate, name)).toBeVisible();
    await editTarget(teammate, name).click();
    await quantity(teammate).fill('4');
    await edit(page, name, '1', 'מהמכשיר הראשון');
    await expect.poll(() => backend.snapshot.items[0].note).toBe('מהמכשיר הראשון');
    await save(teammate);
    await expect(row(page, `${name}, כמות 4`)).toContainText('מהמכשיר הראשון');
    await page.screenshot({ path: testInfo.outputPath('separate-edits-merged.png') });

    await context.setOffline(true);
    await editTarget(page, name).click();
    await note(page).fill('טיוטה ללא חיבור');
    await save(page);
    await page.reload();
    await expect(row(page, `${name}, כמות 4`)).toContainText('טיוטה ללא חיבור');
    await edit(teammate, name, '4', 'הערה מעודכנת');
    await expect.poll(() => backend.snapshot.items[0].note).toBe('הערה מעודכנת');
    await context.setOffline(false);
    await expect(page.locator('.sync-message')).toContainText('שינוי אחד לא הוחל');
    await expect(row(page, `${name}, כמות 4`)).toContainText('הערה מעודכנת');
    await page.screenshot({ path: testInfo.outputPath('offline-edit-conflict.png') });
  } finally { await partnerContext.close(); }
});

test('offline reopen keeps explicit Uncategorized per account, then refreshes the choice on reconnect', async ({ context, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  const name = 'טחינה';
  const icon = () => row(page, `${name}, כמות 1`).locator('.item-category-icon svg');
  const category = () => page.getByRole('combobox', { name: 'קטגוריה', exact: true });
  await login(page, buyer);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await add(page, name);
  await expect(icon()).toHaveAttribute('data-category', 'pantry');
  const original = structuredClone(backend.snapshot);
  await editTarget(page, name).click();
  await category().selectOption('unknown');
  await page.getByRole('button', { name: 'שמירה', exact: true }).click();
  await expect(icon()).toHaveAttribute('data-category', 'unknown');

  await context.setOffline(true);
  await page.reload();
  await expect(icon()).toHaveAttribute('data-category', 'unknown');
  await editTarget(page, name).click();
  await expect(category()).toHaveValue('unknown');
  await expect(category()).toBeDisabled();
  await expect(page.locator('.editor')).toContainText('צריך אינטרנט לשינוי קטגוריה.');
  await page.screenshot({ path: testInfo.outputPath('offline-personal-category.png') });
  backend.setCategoryFor(buyer, name, 'snacks');
  await context.setOffline(false);
  await expect(category()).toHaveValue('snacks');
  await expect(category()).toBeEnabled();
  await page.getByRole('button', { name: 'חזרה', exact: true }).click();
  await expect(icon()).toHaveAttribute('data-category', 'snacks');
  await page.screenshot({ path: testInfo.outputPath('personal-categories-reconnected.png') });

  await openSettings(page);
  await page.getByRole('button', { name: 'יציאה', exact: true }).click();
  await expect(page.getByLabel('כתובת מייל')).toBeVisible();
  await expect.poll(() => page.evaluate(account => localStorage.getItem(`supreme:category-choices:account:v1:${encodeURIComponent(account)}`), buyer)).toBeNull();
  await login(page, partner);
  await expect(icon()).toHaveAttribute('data-category', 'pantry');
  await context.setOffline(true);
  await page.reload();
  await expect(icon()).toHaveAttribute('data-category', 'pantry');
  expect(backend.snapshot).toEqual(original);
});

test('holding an add-menu suggestion adds or restores and opens the regular editor, and tapping still only adds', async ({ context, page, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  const option = (name: string) => page.getByRole('option', { name: new RegExp(name) });
  const ordinary = 'קרקרים לבדיקה';
  const held = 'גרנולה לבדיקה';
  const scrolled = 'קינואה לבדיקה';
  const cdp = isMobile ? await context.newCDPSession(page) : null;
  const openSuggestion = async (name: string) => {
    await entry(page).fill(name);
    await expect(option(name)).toBeVisible();
    const box = (await option(name).boundingBox())!;
    return {x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2)};
  };
  const press = async (name: string, moved = false) => {
    const point = await openSuggestion(name);
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[point] });
    else { await page.mouse.move(point.x,point.y); await page.mouse.down(); }
    if (moved) {
      if (cdp) await cdp.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{...point,y:point.y-65}]});
      else await page.mouse.move(point.x,point.y-65);
    }
    await new Promise(resolve => setTimeout(resolve, 640));
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    else await page.mouse.up();
  };
  try {
    await openSuggestion(ordinary);
    if (isMobile) await option(ordinary).tap(); else await option(ordinary).click();
    await expect(editTarget(page, ordinary)).toBeVisible();
    await expect(page.locator('.editor')).toHaveCount(0);
    await expect.poll(() => backend.snapshot.items.filter(item => item.name === ordinary).length).toBe(1);
    await page.screenshot({path:testInfo.outputPath('plain-tap-adds-only.png')});

    await press(scrolled, true);
    await expect(page.locator('.editor')).toHaveCount(0);
    await expect(sortMenu(page)).toHaveAttribute('aria-expanded','false');
    expect(backend.snapshot.items.some(item => item.name === scrolled)).toBe(false);
    await press(held);
    const editor = page.getByRole('form', {name:`עריכת ${held}`,exact:true});
    await expect(editor).toBeVisible();
    await expect(sortMenu(page)).toHaveAttribute('aria-expanded','false');
    await expect(editor.getByLabel('כמות',{exact:true})).toBeFocused();
    await expect(editor.getByLabel('הערה',{exact:true})).toBeVisible();
    await expect(editor.getByRole('combobox',{name:'קטגוריה',exact:true})).toBeVisible();
    await expect(editor.getByRole('button',{name:'מחיקה',exact:true})).toHaveClass('edit-delete');
    await page.screenshot({path:testInfo.outputPath('held-suggestion-opens-editor.png')});
    await editor.getByLabel('הערה',{exact:true}).fill('לא לשמור את הטיוטה');
    await page.getByRole('button',{name:'חזרה',exact:true}).click();
    await expect(editor).toHaveCount(0);
    await expect(row(page,`${held}, כמות 1`)).not.toContainText('לא לשמור את הטיוטה');
    await expect.poll(() => backend.snapshot.items.filter(item => item.name === held).length).toBe(1);

    await openSuggestion(ordinary);
    if (isMobile) await option(ordinary).tap(); else await option(ordinary).click();
    const located = row(page, `${ordinary}, כמות 1`);
    await expect(located).toBeFocused();
    await expect(located).toHaveClass(/\bhighlight\b/);
    await expect(located).toBeInViewport();
    await expect(row(page, `${held}, כמות 1`)).toBeInViewport();
    await expect(page.locator('.editor')).toHaveCount(0);
    await page.screenshot({path:testInfo.outputPath('short-tap-locates-item-and-neighbor.png')});
    // The behavior is for suggestions, not direct taps on the list itself.
    await editTarget(page, ordinary).click();
    await expect(page.getByRole('form', {name:`עריכת ${ordinary}`,exact:true})).toBeVisible();
    await page.getByRole('button',{name:'חזרה',exact:true}).click();

    await press(held); // Already active: edit in place without adding a duplicate.
    await expect(editor).toBeVisible();
    await editor.getByLabel('כמות',{exact:true}).fill('3');
    await editor.getByLabel('הערה',{exact:true}).fill('עם שקדים');
    await editor.getByRole('button',{name:'שמירה',exact:true}).click();
    await expect(row(page,`${held}, כמות 3`)).toContainText('עם שקדים');
    await buy(page,held).click();
    await expect(page.getByRole('button',{name:`החזרת ${held} לרשימה`})).toBeVisible();
    await press(held);
    await expect(editor.getByLabel('כמות',{exact:true})).toHaveValue('3');
    await expect(editor.getByLabel('הערה',{exact:true})).toHaveValue('עם שקדים');
  } finally { await cdp?.detach(); }
});

test('multiline notes keep fractional weight and remove controls separate at narrow widths', async ({ context, isMobile, page }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  await login(page, buyer);
  const first = 'אגס לדוגמה';
  const second = 'אפרסמון לדוגמה';
  const notes = ['לבחור פירות יציבים ובגודל דומה, מאריזה שכוללת כמה גדלים לפי הצורך.\nאפשר להחליף בפרי עונתי מתאים לפי המלאי.',
    'אריזהחתימהרבשלביתללאהפסקהביןהמיליםכדילבדוקשבירתטקסטארוך\nמשקל לדוגמה: SAMPLE-PACK / בלי תוספות.'];
  for (const [index, name] of [first, second].entries()) {
    await add(page, name);
    await editTarget(page, name).click();
    await page.getByRole('button', { name: 'ק״ג', exact: true }).click();
    await page.getByLabel('כמות', { exact: true }).fill(index ? '998.875' : '1.5');
    await page.getByLabel('הערה', { exact: true }).fill(notes[index]);
    await page.getByRole('button', { name: 'שמירה', exact: true }).click();
    await expect(page.locator('.editor')).toHaveCount(0);
  }
  const widths = isMobile ? [320, 360, 393] : [1100];
  const inspect = async () => page.locator('.active-list li').evaluateAll(items => items.map(item => {
    const note = item.querySelector('.item-note')!;
    const badge = item.querySelector('.quantity')!;
    const remove = item.querySelector('.item-remove')!;
    const check = item.querySelector('.check-button')!;
    function textRects(element: Element) {
      const content = document.createRange(); content.selectNodeContents(element);
      return [...content.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    }
    function overlaps(a: DOMRect, b: DOMRect) {
      return Math.min(a.right,b.right) - Math.max(a.left,b.left) > .5 && Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > .5;
    }
    const noteRects = textRects(note), badgeRects = textRects(badge);
    const badgeBox = badge.getBoundingClientRect(), xBox = remove.getBoundingClientRect(), checkBox = check.getBoundingClientRect();
    return {
      wrapped: new Set(noteRects.map(rect => Math.round(rect.top))).size >= 2,
      collision: noteRects.some(rect => [badgeBox,xBox,checkBox,...badgeRects].some(control => overlaps(rect,control))),
      badgeFits: badgeRects.every(rect => rect.left >= badgeBox.left - .5 && rect.right <= badgeBox.right + .5),
      xFits: xBox.width >= 44,
    };
  }));
  for (const width of widths) {
    await page.setViewportSize({width,height:840});
    await page.locator('.active-list').screenshot({ path: testInfo.outputPath(`multiline-rtl-${width}.png`) });
    const geometry = await inspect();
    expect(geometry).toHaveLength(2);
    for (const measured of geometry) {
      expect(measured).toMatchObject({collision:false,badgeFits:true,xFits:true});
      if (isMobile) expect(measured.wrapped).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await topMenu(page).click();
  await page.getByRole('button', {name:'Switch to English',exact:true}).click();
  for (const width of widths) {
    await page.setViewportSize({width,height:840});
    await page.locator('.active-list').screenshot({ path: testInfo.outputPath(`multiline-ltr-${width}.png`) });
    const geometry = await inspect();
    expect(geometry).toHaveLength(2);
    for (const measured of geometry) {
      expect(measured).toMatchObject({collision:false,badgeFits:true,xFits:true});
      if (isMobile) expect(measured.wrapped).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('diagnostics keep signed-out events and two accounts on one browser separate', async ({ context, page }) => {
  const backend = server();
  await backend.connect(context);
  const key = (account: string) => `supreme-diagnostics:v2:account:${encodeURIComponent(account)}`;
  const localEvents = (storageKey: string) => page.evaluate(k => {
    const data = JSON.parse(localStorage.getItem(k) ?? 'null');
    return data?.rows as { id: string; event: string; outcome?: string; operationId?: string }[] | undefined;
  }, storageKey);
  const oldId = crypto.randomUUID();
  await page.goto(site);
  await page.evaluate(id => localStorage.setItem('supreme-diagnostics:v1', JSON.stringify({ sent: [], rows: [{ id, time: new Date().toISOString(), event: 'list.write' }] })), oldId);
  // Reload initializes the new buffers and discards logs that had no account scope.
  await login(page, buyer);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('supreme-diagnostics:v1'))).toBeNull();
  await add(page, 'Synthetic diagnosis apples');
  await expect.poll(async () => (await localEvents(key(buyer)))?.some(event => event.event === 'list.write' && event.outcome === 'applied')).toBe(true);
  const buyerIds = new Set((await localEvents(key(buyer)))?.map(event => event.id));
  const guestIds = new Set((await localEvents('supreme-diagnostics:v2:guest'))?.map(event => event.id));
  await openSettings(page);
  await page.getByRole('button', { name: 'יציאה', exact: true }).click();
  await expect(page.getByLabel('כתובת מייל')).toBeVisible();
  await expect.poll(() => localEvents(key(buyer))).toBeUndefined();
  await login(page, partner);
  await expect.poll(() => backend.diagnostics.some(event => event.user === partner)).toBe(true);
  await add(page, 'Synthetic diagnosis pears');
  await expect.poll(async () => (await localEvents(key(partner)))?.some(event => event.event === 'list.write' && event.outcome === 'applied')).toBe(true);
  await openSettings(page);
  await expect(page.getByText('יומן תקלות', { exact: true })).toHaveCount(0);
  const partnerEvents = await localEvents(key(partner)) ?? [];
  for (const id of [...buyerIds, ...guestIds, oldId]) {
    expect(partnerEvents.some(event => event.id === id)).toBe(false);
    expect(backend.diagnostics.some(batch => batch.user === partner && batch.eventIds.includes(id))).toBe(false);
  }
  expect(partnerEvents.some(event => event.event === 'list.write' && event.operationId)).toBe(true);
});

test('add suggestions handle touch without pointer events or a compatibility click', async ({ context, page, isMobile }, testInfo) => {
  test.skip(!isMobile, 'Native touch paths are checked in the mobile browser project.');
  const backend = server();
  await backend.connect(context);
  await context.addInitScript(() => {
    // A mobile browser can omit the pointer stream or the click after touch.
    // Leave native touch events and keyboard focus behavior untouched.
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click']) {
      document.addEventListener(type, event => {
        if (event.target instanceof Element && event.target.closest('.choices')) event.stopImmediatePropagation();
      }, { capture: true });
    }
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page, buyer);
  const existing = 'תפוחים לבדיקה';
  const newItem = 'גרנולה לבדיקה';
  await add(page, existing);
  const touch = await context.newCDPSession(page);
  async function hold(name: string, delay: number, cancel = false) {
    await entry(page).focus();
    await entry(page).fill(name);
    const option = page.getByRole('option', { name: new RegExp(name) });
    await expect(option).toBeVisible();
    await expect(entry(page)).toBeFocused();
    const text = option.locator('bdi').first();
    const box = (await text.boundingBox())!;
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), id: 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    await touch.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
  }
  try {
    await hold(existing, 0);
    await expect(row(page, `${existing}, כמות 1`)).toHaveClass(/\bhighlight\b/);
    await expect(page.locator('.editor')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('mobile-short-tap.png') });
    await hold(newItem, 700, true);
    await expect(page.locator('.editor')).toHaveCount(0);
    await expect(editTarget(page, newItem)).toHaveCount(0);
    await hold(newItem, 750);
    const editor = page.getByRole('form', { name: `עריכת ${newItem}`, exact: true });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel('כמות', { exact: true })).toBeFocused();
    await expect(sortMenu(page)).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => backend.snapshot.items.filter(item => item.name === newItem).length).toBe(1);
    await page.screenshot({ path: testInfo.outputPath('mobile-long-press.png') });
  } finally { await touch.detach(); }
});

test('About is a main-menu action with GitHub artwork; settings keeps one invite and no tap-test', async ({context,page,isMobile},testInfo)=>{
  await server().connect(context); await login(page,buyer);
  if(isMobile)await page.setViewportSize({width:320,height:760});
  await topMenu(page).click();
  const menu=page.locator('.compact-top-menu .list-menu-panel');
  const aboutAction=menu.getByRole('button',{name:'אודות',exact:true});
  await expect(aboutAction).toBeVisible();
  await expect(menu.getByRole('button',{name:'הגדרות חשבון',exact:true})).toBeVisible();
  await menu.screenshot({path:testInfo.outputPath('main-menu-he.png')});
  await aboutAction.click();
  const about=page.getByRole('dialog',{name:'אודות',exact:true});
  await expect(about).toBeVisible();
  await expect(menu).toBeHidden();
  const banner=about.getByRole('img',{name:'Supreme',exact:true});
  await expect(banner).toHaveAttribute('src',/supreme-banner.*\.svg$/);
  await expect.poll(()=>banner.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0);
  await expect(about.locator('.about-tagline')).toHaveText('רשימת קניות שאנשים ועוזרים יכולים לערוך יחד, מהתכנון ועד הסימון בסופר.');
  await expect(about.getByText('פיתוח ע״י אינסטינקט ו־tomron27')).toBeVisible();
  await expect(about.getByRole('link',{name:'הפרויקט ב־GitHub'})).toHaveAttribute('href','https://github.com/tomron27/supreme');
  await about.screenshot({path:testInfo.outputPath('about-he.png')});
  await about.getByRole('button',{name:'סגירה',exact:true}).click();
  await expect(topMenu(page)).toBeFocused();
  await openSettings(page);
  const settings=page.getByRole('dialog',{name:'הגדרות חשבון',exact:true});
  await expect(settings.getByText('אודות',{exact:true})).toHaveCount(0);
  await expect(settings.getByRole('button',{name:'הזמנת חבר',exact:true})).toHaveCount(1);
  await expect(settings.getByRole('button',{name:'הזמנה לאפליקציה',exact:true})).toHaveCount(0);
  await settings.screenshot({path:testInfo.outputPath('one-invitation-he.png')});
  await expect(settings.getByText('יומן תקלות',{exact:true})).toHaveCount(0);
  await expect(settings.getByRole('button',{name:'בדיקת לחיצה',exact:true})).toHaveCount(0);
  await expect(settings.getByRole('button',{name:'הורדת יומן',exact:true})).toHaveCount(0);
});

test('New List opens in a popup without About or a user-facing error log', async ({context,page,isMobile},testInfo)=>{
  await server().connect(context);
  if(isMobile) await page.setViewportSize({width:320,height:790});
  await page.goto(site);
  await expect(page.getByRole('heading',{name:'כניסה',exact:true})).toBeVisible();
  await expect(page.getByText('יומן תקלות',{exact:true})).toHaveCount(0);
  await login(page,buyer);
  for (const [locale,title,name,submit,back,about,log] of [
    ['he','רשימה חדשה','שם הרשימה','יצירת רשימה','ביטול','אודות','יומן תקלות'],
    ['en','New list','List name','Create list','Cancel','About','Diagnostics'],
  ]) {
    if(locale==='en') { await topMenu(page).click(); await page.getByRole('button',{name:'Switch to English',exact:true}).click(); }
    const trigger=page.getByRole('button',{name:title,exact:true});
    await expect(trigger).toHaveAttribute('aria-haspopup','dialog');
    await trigger.click();
    const create=page.getByRole('dialog',{name:title,exact:true});
    await expect(create).toBeVisible();
    await expect(page.locator('.compact-shell')).toBeVisible();
    await expect(create.getByLabel(name,{exact:true})).toBeVisible();
    await expect(create.getByRole('button',{name:submit,exact:true})).toBeDisabled();
    await expect(create.getByText(about,{exact:true})).toHaveCount(0);
    await expect(create.getByText(log,{exact:true})).toHaveCount(0);
    await page.screenshot({path:testInfo.outputPath(`create-list-${locale}.png`),animations:'disabled'});
    await expect(create.getByRole('button',{name:back,exact:true})).toBeVisible();
    await (await popupBack(create,locale)).click();
    await expect(create).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(create).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await topMenu(page).click();
    await page.getByRole('button',{name:about,exact:true}).click();
    const aboutDialog=page.getByRole('dialog',{name:about,exact:true});
    await expect(aboutDialog.getByRole('img',{name:'Supreme',exact:true})).toBeVisible();
    await aboutDialog.screenshot({path:testInfo.outputPath(`menu-about-${locale}.png`),animations:'disabled'});
    await (await popupBack(aboutDialog,locale)).click();
    await expect(aboutDialog).toHaveCount(0);
  }
});

for(const locale of ['he','en'] as const) test(`dropdowns stay flat and popup actions align in ${locale}`, async ({page,context,isMobile},testInfo)=>{
  const en=locale==='en';
  const labels=en?{close:'Close',name:'Item name',delete:'Delete list',invite:'Friend invite',out:'Sign out',share:'Copy share link',shareDialog:'Share',copy:'Copy link',sort:'Sort',byCategory:'By category'}:
    {close:'סגירה',name:'שם פריט',delete:'מחיקת רשימה',invite:'הזמנת חבר',out:'יציאה',share:'העתקת קישור לשיתוף',shareDialog:'שיתוף',copy:'העתקת קישור',sort:'מיון',byCategory:'לפי קטגוריות'};
  const gone='Button sample';
  await server().connect(context);
  if(isMobile)await page.setViewportSize({width:320,height:790});
  await page.goto(site);
  if(en) await page.getByRole('button',{name:'Switch to English',exact:true}).click();
  const color=async(selector:string,expected:string)=>{
    const locator=page.locator(selector).first();await expect(locator).toBeVisible();
    await expect.poll(()=>locator.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe(expected);
    const rect=await locator.boundingBox();expect(rect?.height??0).toBeGreaterThanOrEqual(44);
  };
  const save=async(name:string,selector?:string)=>{
    const path=testInfo.outputPath(`${name}-${locale}.png`);
    if(selector)await page.locator(selector).screenshot({path,animations:'disabled'});else await page.screenshot({path,animations:'disabled'});
  };
  await color('.google-login','rgb(255, 255, 255)');
  if(en)await page.getByRole('button',{name:'מעבר לעברית',exact:true}).click();
  await login(page,buyer);
  if(en){await topMenu(page).click();await page.getByRole('button',{name:'Switch to English',exact:true}).click();}
  const input=page.getByRole('combobox',{name:labels.name,exact:true});
  await input.fill(gone);await input.press('Enter');
  await expect(page.locator('.active-list .item-name').getByText(gone,{exact:true})).toBeVisible();
  await input.click();await input.press('Escape');
  await color('.add-button','rgb(21, 67, 55)');
  await color('.compact-top-menu .list-menu-trigger','rgb(255, 255, 255)');
  await color('.list-icon-delete','rgb(255, 255, 255)');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const sort=page.getByRole('button',{name:labels.sort,exact:true});
  await color('.compact-sort .list-menu-trigger','rgb(255, 255, 255)');
  await sort.click();
  const categorySort=page.getByRole('button',{name:labels.byCategory,exact:true});
  await expect(categorySort).toBeVisible();
  if(await categorySort.getAttribute('aria-pressed')!=='true'){await categorySort.click();await sort.click();}
  await expect(categorySort).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>categorySort.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(237, 242, 233)');
  await expect.poll(()=>categorySort.evaluate(el=>getComputedStyle(el).borderTopWidth)).toBe('0px');
  await save('popup-sort');
  await sort.press('Escape');
  const menuTrigger=topMenu(page);
  await menuTrigger.click();
  await expect(menuTrigger).toHaveAttribute('aria-expanded','true');
  const menuRow=page.locator('.compact-top-menu .list-menu-panel button').first();
  await expect.poll(()=>menuRow.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  await expect.poll(()=>menuRow.evaluate(el=>getComputedStyle(el).borderTopWidth)).toBe('0px');
  await save('popup-menu');
  await menuTrigger.press('Escape');
  await expect(menuTrigger).toHaveAttribute('aria-expanded','false');
  await expect(menuTrigger).toBeFocused();
  await page.locator('.row-edit-target').filter({hasText:gone}).click();
  await color('.edit-actions .primary','rgb(21, 67, 55)');
  const sizes=await page.locator('.edit-actions button').evaluateAll(buttons=>buttons.map(button=>button.getBoundingClientRect().height));
  expect(Math.max(...sizes)-Math.min(...sizes)).toBeLessThanOrEqual(1);
  await page.locator('.edit-actions .primary').click();
  await page.getByRole('button',{name:labels.delete,exact:true}).click();
  await color('dialog[open] .danger','rgb(132, 45, 34)');
  await color('.list-delete-dialog .delete-cancel','rgb(36, 83, 72)');
  const cancel=page.locator('.list-delete-dialog .delete-cancel');
  const remove=page.locator('.list-delete-dialog .danger');
  await expect(cancel).toBeFocused();
  const [cancelBox,removeBox]=await Promise.all([cancel.boundingBox(),remove.boundingBox()]);
  expect(cancelBox).not.toBeNull();expect(removeBox).not.toBeNull();
  expect(Math.abs(cancelBox!.width-removeBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(cancelBox!.height-removeBox!.height)).toBeLessThanOrEqual(1);
  await expect(cancel).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(remove).toHaveCSS('color','rgb(255, 255, 255)');
  await save('popup-delete','dialog[open]');
  const deleteBack=await popupBack(page.locator('.list-delete-dialog'),locale);
  if(isMobile) await deleteBack.tap(); else await deleteBack.click();
  await expect(page.locator('.list-delete-dialog')).not.toBeVisible();
  await expect(page.locator('.active-list .item-name').getByText(gone,{exact:true})).toBeVisible();
  await page.getByRole('button',{name:labels.delete,exact:true}).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.list-delete-dialog')).not.toBeVisible();
  await page.getByRole('button',{name:labels.share,exact:true}).click();
  await color('dialog[open] button.primary','rgb(21, 67, 55)');
  const sharePanel = page.getByRole('dialog',{name:labels.shareDialog,exact:true});
  const copyBox = (await sharePanel.getByRole('button',{name:labels.copy,exact:true}).boundingBox())!;
  const shareBox = (await sharePanel.boundingBox())!;
  expect(Math.abs((copyBox.x+copyBox.width/2)-(shareBox.x+shareBox.width/2))).toBeLessThanOrEqual(9);
  const shareBack=await popupBack(page.getByRole('dialog',{name:labels.shareDialog,exact:true}),locale);
  await save('popup-share','dialog[open]');
  if(isMobile) await shareBack.tap(); else await shareBack.click();
  await expect(page.locator('.compact-shell dialog[open]')).toHaveCount(0);
  await openSettings(page);
  const settings=page.locator('dialog.compact-settings');
  const invite=settings.getByRole('button',{name:labels.invite,exact:true});
  const signOut=settings.getByRole('button',{name:labels.out,exact:true});
  await expect(invite).toBeVisible();await expect(signOut).toBeVisible();
  const [inv,out]=await Promise.all([invite.boundingBox(),signOut.boundingBox()]);
  expect(Math.abs((inv?.y??0)-(out?.y??0))).toBeLessThanOrEqual(1);
  await save('popup-settings','dialog.compact-settings');
  await invite.click();
  await expect(page.locator('dialog.friend-invite-dialog').getByRole('button',{name:labels.copy,exact:true})).toBeVisible();
  await save('popup-referral','dialog.friend-invite-dialog');
  const referral = page.getByRole('dialog',{name:labels.invite,exact:true});
  await (await popupBack(referral,locale)).click();
  await expect(referral).toHaveCount(0);
  await expect(invite).toBeFocused();
  await (await popupBack(settings,locale)).click();
  await expect(settings).not.toBeVisible();
});

test('Android keyboard blur does not dismiss a suggestion before the held finger is released', async ({ context, page, isMobile }, testInfo) => {
  test.skip(!isMobile, 'This reproduces the Chrome Android touch sequence.');
  const backend = server();
  await backend.connect(context);
  await page.setViewportSize({ width: 360, height: 700 });
  await login(page, buyer);
  const existing = 'תפוחים לבדיקה';
  await add(page, existing);
  const touch = await context.newCDPSession(page);
  async function press() {
    await entry(page).focus();
    await entry(page).fill(existing);
    const option = page.getByRole('option', { name: new RegExp(existing) });
    await expect(option).toBeVisible();
    const box = (await option.boundingBox())!;
    const point = { x: Math.round(box.x + box.width * .75), y: Math.round(box.y + box.height / 2) };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    // Device trace: Chrome lets the keyboard lose focus before the context menu
    // and before lifting the finger. Emulation needs explicit focus loss.
    await entry(page).evaluate((input: HTMLElement) => input.blur());
    await expect(entry(page)).not.toBeFocused();
    await expect(option).toBeVisible();
    return option;
  }
  try {
    await entry(page).focus();
    await entry(page).fill(existing);
    await expect(page.locator('.choices')).toBeVisible();
    await entry(page).evaluate((input: HTMLElement) => input.blur());
    await expect(page.locator('.choices')).toHaveCount(0);

    await press();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(row(page, `${existing}, כמות 1`)).toHaveClass(/\bhighlight\b/);
    await expect(page.locator('.editor')).toHaveCount(0);

    await press();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(page.locator('.editor')).toHaveCount(0);
    const option = await press();
    const canceledContextMenu = await option.evaluate(element => !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    expect(canceledContextMenu).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 700));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const editor = page.getByRole('form', { name: `עריכת ${existing}`, exact: true });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel('כמות', { exact: true })).toBeFocused();
    await expect(sortMenu(page)).toHaveAttribute('aria-expanded', 'false');
    expect(backend.snapshot.items.filter(item => item.name === existing)).toHaveLength(1);
    await page.screenshot({ path: testInfo.outputPath('long-press-after-keyboard-blur.png') });
  } finally { await touch.detach(); }
});

test('list header mirrors the logo, icon and menu placement by language', async ({page,context,isMobile},testInfo)=>{
  await server().connect(context);
  if(isMobile) await page.setViewportSize({width:320,height:790});
  await page.goto(site);
  const signIn=page.locator('.signin-login');
  await expect(signIn).toBeVisible();
  expect((await page.locator('.topbar .brand-icon').boundingBox())!.x).toBeGreaterThan((await page.locator('.topbar .brand-wordmark').boundingBox())!.x);
  await login(page,buyer);
  for(const locale of ['he','en']) {
    const brand=page.locator('.compact-shell .topbar .brand');
    const menu=topMenu(page);
    await expect(brand).toBeVisible();
    const [bar,logo,icon,word,trigger]=await Promise.all([
      page.locator('.compact-shell .topbar').boundingBox(),brand.boundingBox(),brand.locator('.brand-icon').boundingBox(),brand.locator('.brand-wordmark').boundingBox(),menu.boundingBox(),
    ]);
    const rtl=locale==='he';
    const left=(rect:{x:number})=>rect.x;
    const right=(rect:{x:number;width:number})=>rect.x+rect.width;
    expect(Math.abs(rtl ? right(bar!)-right(logo!) : left(bar!)-left(logo!))).toBeLessThan(2);
    expect(Math.abs(rtl ? left(bar!)-left(trigger!) : right(bar!)-right(trigger!))).toBeLessThan(2);
    if(rtl) expect(right(word!)).toBeLessThan(left(icon!));
    else expect(right(icon!)).toBeLessThan(left(word!));
    await expect(brand.locator('.brand-icon')).toHaveCSS('transform','none');
    await expect(brand.locator('.brand-wordmark svg')).toHaveCSS('transform','none');
    if(locale==='he'){for(const name of ['עגבניות','לחם','חלב'])await add(page,name);}
    await page.screenshot({path:testInfo.outputPath(`list-header-${locale}.png`),animations:'disabled'});
    if(isMobile) await menu.tap(); else await menu.click();
    const panel=page.locator('.compact-top-menu .list-menu-panel');
    await expect(panel).toBeVisible();
    const box=(await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(Math.abs(rtl ? left(trigger!)-left(box) : right(trigger!)-right(box))).toBeLessThan(2);
    await page.screenshot({path:testInfo.outputPath(`list-header-menu-${locale}.png`),animations:'disabled'});
    if(locale==='he') await panel.getByRole('button',{name:'Switch to English',exact:true}).click();
    else await menu.press('Escape');
    await expect(panel).not.toBeVisible();
  }
});

test('list quick actions are next to the picker in Hebrew and English', async ({ page, context, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  if (isMobile) await page.setViewportSize({ width: 393, height: 790 });
  await login(page, buyer);
  await add(page, 'תפוחים לבדיקה');
  for (const rtl of [true, false]) {
    const picker = page.getByRole('combobox', { name: rtl ? 'רשימה נוכחית' : 'Current list', exact: true });
    const toolbar = page.locator('.list-quick-actions');
    const labels = rtl ? ['שינוי שם הרשימה', 'העתקת קישור לשיתוף', 'ייצוא רשימה', 'רשימה חדשה', 'מחיקת רשימה'] :
      ['Rename list', 'Copy share link', 'Export list', 'New list', 'Delete list'];
    await expect(toolbar.getByRole('button')).toHaveCount(5);
    await expect(toolbar.getByRole('button').first()).toHaveAttribute('aria-label',labels[0]);
    const pickerBox = (await picker.boundingBox())!;
    const controlsBox = (await page.locator('.list-control-row').boundingBox())!;
    const toolbarBox = (await toolbar.boundingBox())!;
    expect(Math.abs(rtl ? toolbarBox.x - controlsBox.x :
      (toolbarBox.x + toolbarBox.width) - (controlsBox.x + controlsBox.width))).toBeLessThan(2);
    expect(pickerBox.width).toBeGreaterThan(80);
    for (const label of labels) {
      const button = toolbar.getByRole('button', { name: label, exact: true });
      await expect(button).toBeVisible();
      const bounds = (await button.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(bounds.y - pickerBox.y)).toBeLessThan(5);
      if (rtl) expect(bounds.x + bounds.width).toBeLessThanOrEqual(pickerBox.x);
      else expect(bounds.x).toBeGreaterThanOrEqual(pickerBox.x + pickerBox.width);
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(isMobile ? 393 : 1440);
    await page.screenshot({ path: testInfo.outputPath(`list-icons-${rtl ? 'he' : 'en'}.png`) });
    const rename = toolbar.getByRole('button',{name:labels[0],exact:true});
    await rename.click();
    const renameModal = page.getByRole('dialog',{name:labels[0],exact:true});
    await expect(renameModal.getByRole('textbox')).toBeFocused();
    await page.screenshot({path:testInfo.outputPath(`rename-toolbar-${rtl?'he':'en'}.png`)});
    await (await popupBack(renameModal,rtl?'he':'en')).click();
    await expect(rename).toBeFocused();
    if (isMobile) {
      await page.setViewportSize({width:320,height:790});
      const narrowToolbar = (await toolbar.boundingBox())!;
      const narrowPicker = (await picker.boundingBox())!;
      expect(narrowToolbar.y).toBeGreaterThanOrEqual(narrowPicker.y + narrowPicker.height);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await page.screenshot({path:testInfo.outputPath(`list-icons-narrow-${rtl?'he':'en'}.png`)});
      await page.setViewportSize({width:393,height:790});
    }
    const shareButton = toolbar.getByRole('button', {name:labels[1],exact:true});
    await shareButton.click();
    const sharePopup = page.getByRole('dialog',{name:rtl?'שיתוף':'Share',exact:true});
    await page.screenshot({path:testInfo.outputPath(`copy-pass-share-${rtl?'he':'en'}.png`)});
    await expect(sharePopup).toBeVisible();
    const backdrop = (await sharePopup.boundingBox())!;
    expect(backdrop.y).toBeGreaterThan(12);
    if (isMobile) await page.touchscreen.tap(12, 12);
    else await page.mouse.click(12, 12);
    await expect(sharePopup).toHaveCount(0);
    await expect(shareButton).toBeFocused();
    const exportButton = toolbar.getByRole('button', { name: labels[2], exact: true });
    await exportButton.click();
    const dialog = page.getByRole('dialog', { name: rtl ? 'ייצוא הרשימה' : 'Export list', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('textarea')).toHaveValue(/תפוחים לבדיקה/);
    await page.screenshot({path:testInfo.outputPath(`copy-pass-export-${rtl?'he':'en'}.png`)});
    await (await popupBack(dialog,rtl?'he':'en')).click();
    await expect(exportButton).toBeFocused();
    await topMenu(page).click();
    await expect(page.locator('.compact-top-menu .list-menu-panel button')).toHaveCount(4);
    for (const label of labels) await expect(page.locator('.compact-top-menu').getByRole('button', { name: label, exact: true })).toHaveCount(0);
    if (rtl) await page.getByRole('button', { name: 'Switch to English', exact: true }).click();
  }
});

test('autocomplete ranks Bought above catalog and keeps typed text as an explicit choice', async ({ page, context, isMobile }, testInfo) => {
  const backend = server();
  await backend.connect(context);
  if (isMobile) await page.setViewportSize({ width: 320, height: 790 });
  await login(page, buyer);
  await add(page, 'שמן זית');
  await edit(page, 'שמן זית', '3', 'לבדיקה');
  await buy(page, 'שמן זית').click();
  await add(page, 'שמן שומשום');
  await entry(page).fill('שמן');
  const options = page.locator('.choices [role="option"]');
  await expect(options.first()).toHaveAccessibleName(/שמן זית נקנה בעבר/);
  await expect(options.nth(1)).toHaveAccessibleName(/שמן שומשום.*ברשימה/);
  await expect(options.getByText('מהקטלוג').first()).toBeVisible();
  await expect(options.last().locator('bdi').first()).toHaveText('שמן');
  await expect(options.last()).toContainText('פריט חדש');
  expect(await options.count()).toBeLessThanOrEqual(6);
  await expect(options.locator('bdi').getByText('שמן זית', { exact: true })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('catalog-autocomplete-he.png') });
  await entry(page).press('ArrowDown');
  await entry(page).press('Enter');
  await expect(row(page, 'שמן זית, כמות 3')).toContainText('לבדיקה');
  await entry(page).fill('עגבנ');
  const tomato = page.getByRole('option', { name: /עגבניות שרי .*מהקטלוג/ });
  await expect(tomato).toBeVisible();
  if (isMobile) await tomato.tap(); else await tomato.click();
  await expect(row(page, 'עגבניות שרי, כמות 1 ק״ג')).toBeVisible();
  await entry(page).fill('קינ');
  await expect(options.first()).toContainText('קינואה');
  await entry(page).press('Enter');
  await expect(row(page, 'קינ, כמות 1')).toBeVisible();
  await expect(row(page, 'קינואה, כמות 1')).toHaveCount(0);
  await topMenu(page).click();
  await page.getByRole('button', { name: 'Switch to English', exact: true }).click();
  const english = page.getByRole('combobox', { name: 'Item name', exact: true });
  await english.fill('blue');
  await expect(options.first()).toHaveAccessibleName(/Blueberries From the catalog/);
  await page.screenshot({ path: testInfo.outputPath('catalog-autocomplete-en.png') });
  await english.press('ArrowDown');
  await english.press('Shift+Enter');
  await expect(page.getByRole('form', { name: 'Edit Blueberries', exact: true })).toBeVisible();
});

test('sync benchmark: ten visible minutes, an echoed edit, offline replay, and revoked membership', async ({ browser, context, page }, testInfo) => {
  const backend = server();
  type Traffic = ReturnType<typeof backend.takeTraffic>;
  const relevant = (rpc: string) => ['grocery_snapshot_for','grocery_sync_for','grocery_list_directory','grocery_apply_for','grocery_patch_item_for'].includes(rpc);
  const summarize = (traffic: Traffic, user: string) => {
    const calls = traffic.filter(row => row.user === user && relevant(row.rpc));
    return { calls: calls.length, requestBytes: calls.reduce((n, r) => n + r.requestBytes, 0),
      responseBytes: calls.reduce((n, r) => n + r.responseBytes, 0),
      byRpc: Object.fromEntries([...new Set(calls.map(r => r.rpc))].map(rpc => [rpc, calls.filter(r => r.rpc === rpc).length])) };
  };
  backend.seedPurchases();
  const peerContext = await browser.newContext();
  try {
    await backend.connect(context);
    await backend.connect(peerContext);
    const peer = await peerContext.newPage();
    await page.clock.install();
    await peer.clock.install();
    await login(page, buyer);
    await login(peer, partner);
    await expect(entry(page)).toBeVisible();
    await expect(entry(peer)).toBeVisible();
    await expect.poll(() => backend.sockets).toBe(2);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
    backend.takeTraffic();

    for (let i = 0; i < 10; i++) {
      const check = page.waitForResponse(r => /\/rpc\/grocery_(snapshot|sync)_for$/.test(r.url()) && r.request().method() === 'POST');
      await page.clock.fastForward(60_000);
      await check;
    }
    const idle = summarize(backend.takeTraffic(), buyer);
    expect(idle.byRpc).toEqual({ grocery_sync_for: 10, grocery_list_directory: 2 });
    expect(idle.responseBytes).toBeLessThan(500);

    await add(page, 'פריט סנכרון נסיוני');
    await expect(row(peer, 'פריט סנכרון נסיוני, כמות 1')).toBeVisible();
    await expect(page.locator('.sync-message')).toHaveCount(0);
    const both = backend.takeTraffic();
    const editRound = { writer: summarize(both, buyer), peer: summarize(both, partner) };
    expect(editRound.writer.byRpc).toEqual({ grocery_apply_for: 1 });
    expect(editRound.peer.byRpc).toEqual({ grocery_sync_for: 1 });
    await page.screenshot({ path: testInfo.outputPath('sync-two-device-proof.png') });

    await context.setOffline(true);
    await add(page, 'פריט ללא חיבור');
    await expect(row(page, 'פריט ללא חיבור, כמות 1')).toBeVisible();
    expect(backend.snapshot.items.some(item => item.name === 'פריט ללא חיבור')).toBeFalsy();
    await page.reload();
    await expect(row(page, 'פריט ללא חיבור, כמות 1')).toBeVisible();
    await context.setOffline(false);
    await expect(row(peer, 'פריט ללא חיבור, כמות 1')).toBeVisible();
    await expect(page.locator('.sync-message')).toHaveCount(0);
    const replay = summarize(backend.takeTraffic(), buyer);
    expect(replay.byRpc.grocery_apply_for).toBe(1);

    backend.revokePeer();
    await peer.bringToFront();
    await peer.clock.fastForward(60_000);
    await expect(entry(peer)).toHaveCount(0);
    await expect(row(peer, 'פריט סנכרון נסיוני, כמות 1')).toHaveCount(0);
    await expect.poll(() => peer.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('supreme:shared:') && k.endsWith(':snapshot')))).toEqual([]);
    const measured = { project: testInfo.project.name, idle, editRound, replay,
      revoked: summarize(backend.takeTraffic(), partner), responseMetric: 'UTF-8 uncompressed synthetic JSON bodies, excludes headers and WebSocket' };
    await testInfo.attach('sync-traffic', { body: JSON.stringify(measured, null, 2), contentType: 'application/json' });
    console.log('SUPREME_SYNC_MEASURE', JSON.stringify(measured));
  } finally { await peerContext.close(); }
});

test('revision sync catches missed events and directory membership changes on the minute heartbeat', async ({ browser, context, page }, testInfo) => {
  const backend = server();
  const revokeExtra = backend.grantSibling(partner);
  const teammateContext = await browser.newContext();
  try {
    await backend.connect(context);
    await backend.connect(teammateContext);
    const teammate = await teammateContext.newPage();
    await teammate.clock.install();
    await login(page, buyer);
    await login(teammate, partner);
    await expect(entry(page)).toBeVisible();
    await expect(entry(teammate)).toBeVisible();
    await expect(teammate.locator('.list-controls option').filter({ hasText: 'רשימת בדיקה נוספת' })).toHaveCount(1);
    await expect.poll(() => backend.sockets).toBe(2);
    await teammate.bringToFront();
    await expect.poll(() => teammate.evaluate(() => document.visibilityState)).toBe('visible');
    backend.missEventsFor(partner);
    await add(page, 'עדכון בבדיקה');
    await expect(row(page, 'עדכון בבדיקה, כמות 1')).toBeVisible();
    await expect.poll(() => backend.snapshot.items.some(item => item.name === 'עדכון בבדיקה')).toBe(true);
    await expect(row(teammate, 'עדכון בבדיקה, כמות 1')).toHaveCount(0);
    revokeExtra();
    await teammate.clock.fastForward(60_000);
    await expect(row(teammate, 'עדכון בבדיקה, כמות 1')).toBeVisible();
    await expect(teammate.locator('.list-controls option').filter({ hasText: 'רשימת בדיקה נוספת' })).toHaveCount(0);
    await teammate.screenshot({ path: testInfo.outputPath('sync-live-heartbeat-proof.png') });
  } finally { await teammateContext.close(); }
});

test('revision sync preserves newer notifications arriving during a stale inflight response', async ({ browser, context, page }) => {
  const backend = server();
  const teammateContext = await browser.newContext();
  let pending: ReturnType<typeof backend.holdNextSyncFor> | undefined;
  try {
    await backend.connect(context);
    await backend.connect(teammateContext);
    const teammate = await teammateContext.newPage();
    await login(page, buyer);
    await login(teammate, partner);
    await expect(entry(page)).toBeVisible();
    await expect(entry(teammate)).toBeVisible();
    await expect.poll(() => backend.sockets).toBe(2);
    backend.takeTraffic();
    pending = backend.holdNextSyncFor(partner);
    await add(page, 'גרסה ראשונה לבדיקה');
    await pending.held;
    await add(page, 'גרסה שנייה לבדיקה');
    await expect.poll(() => backend.snapshot.revision).toBe(2);
    await expect(row(teammate, 'גרסה שנייה לבדיקה, כמות 1')).toHaveCount(0);
    pending.release();
    await expect(row(teammate, 'גרסה ראשונה לבדיקה, כמות 1')).toBeVisible();
    await expect(row(teammate, 'גרסה שנייה לבדיקה, כמות 1')).toBeVisible();
    const peerReads = backend.takeTraffic(partner).filter(r => r.rpc === 'grocery_sync_for');
    expect(peerReads).toHaveLength(2);
  } finally { pending?.release(); await teammateContext.close(); }
});

test('editor shares a reader link and exports, reader only views, and owner can rename', async ({browser, context, page, isMobile}, testInfo) => {
  const backend=server();
  const peerContext=await browser.newContext(isMobile ? {viewport:{width:393,height:852},isMobile:true,hasTouch:true} : {viewport:{width:1440,height:1024}});
  try {
    await backend.connect(context);
    await backend.connect(peerContext);
    await login(page,partner);
    await add(page,'חלב לבדיקה');
    await login(await peerContext.newPage(),outsider);
    const peer=peerContext.pages()[0];
    const controls=page.locator('.list-quick-actions');
    const share=controls.getByRole('button',{name:'העתקת קישור לשיתוף',exact:true});
    const download=controls.getByRole('button',{name:'ייצוא רשימה',exact:true});
    await expect(share).toBeVisible(); await expect(download).toBeVisible();
    await expect(controls.getByRole('button',{name:'מחיקת רשימה',exact:true})).toHaveCount(0);
    const picker=page.getByRole('combobox',{name:'רשימה נוכחית',exact:true});
    const inset=await picker.evaluate(el=>parseFloat(getComputedStyle(el).paddingInlineEnd));
    const arrow=(await page.locator('.compact-picker-chevron').boundingBox())!;
    const select=(await picker.boundingBox())!;
    expect(arrow.x-select.x+arrow.width+6).toBeLessThanOrEqual(inset);
    await page.screenshot({path:testInfo.outputPath('roles-editor-he.png')});
    await topMenu(page).click();
    await expect(page.getByRole('button',{name:'שינוי שם הרשימה',exact:true})).toHaveCount(0);
    await page.keyboard.press('Escape');
    backend.refuseExport(true);
    await download.click();
    await expect(page.getByRole('alert')).toContainText('הייצוא לא זמין כרגע.');
    await expect(page.getByRole('dialog',{name:'ייצוא הרשימה'})).toHaveCount(0);
    backend.refuseExport(false);
    await download.click();
    const exportDialog=page.getByRole('dialog',{name:'ייצוא הרשימה'});
    await expect(exportDialog.locator('textarea')).toHaveValue(/חלב לבדיקה/);
    await page.keyboard.press('Escape');
    await share.click();
    const dialog=page.getByRole('dialog',{name:'שיתוף',exact:true});
    await expect(dialog.getByRole('combobox',{name:'הרשאה',exact:true})).toHaveValue('editor');
    await dialog.getByRole('combobox',{name:'הרשאה',exact:true}).selectOption('reader');
    await page.screenshot({path:testInfo.outputPath('roles-share-he.png')});
    await dialog.getByRole('button',{name:'העתקת קישור',exact:true}).click();
    await expect(page.getByRole('dialog',{name:'הקישור הועתק',exact:true})).toBeVisible();
    const link=await page.evaluate(()=>navigator.clipboard.readText());
    await peer.goto(link);
    await peer.getByRole('button',{name:'הצטרפות לרשימה'}).click();
    await expect(peer.getByText('רמת הרשאה: קורא',{exact:true})).toHaveCount(0);
    await expect(peer.getByText('חלב לבדיקה',{exact:true})).toBeVisible();
    await expect(entry(peer)).toHaveCount(0);
    await expect(peer.locator('.purchase-button,.item-remove,.reuse,button.row-edit-target')).toHaveCount(0);
    await expect(peer.locator('.list-quick-actions button')).toHaveCount(1);
    await peer.getByText('חלב לבדיקה',{exact:true}).click();
    await expect(peer.locator('.edit-form')).toHaveCount(0);
    await peer.screenshot({path:testInfo.outputPath('roles-reader-he.png')});
    await topMenu(peer).click();
    await peer.getByRole('button',{name:'Switch to English',exact:true}).click();
    await expect(peer.getByText('Access level: Reader',{exact:true})).toHaveCount(0);
    await peer.screenshot({path:testInfo.outputPath('roles-reader-en.png')});
    const ownerContext=await browser.newContext();
    try {
      await backend.connect(ownerContext);
      const ownerPage=await ownerContext.newPage(); await login(ownerPage,buyer);
      await ownerPage.locator('.list-quick-actions').getByRole('button',{name:'שינוי שם הרשימה',exact:true}).click();
      const rename=ownerPage.getByRole('dialog',{name:'שינוי שם הרשימה',exact:true});
      await expect(rename).toBeVisible();
      await rename.getByRole('textbox',{name:'שם הרשימה',exact:true}).fill('רשימת בדיקה חדשה');
      await rename.getByRole('button',{name:'שמירה',exact:true}).click();
      await expect(ownerPage.getByRole('heading',{name:'רשימת בדיקה חדשה',exact:true})).toBeVisible();
    } finally { await ownerContext.close(); }
  } finally { await peerContext.close(); }
});

test('shows the approved tagline below the sign-in title in each language', async ({page, context, isMobile}, testInfo) => {
  await server().connect(context);
  if (isMobile) await page.setViewportSize({width:320,height:790});
  await page.goto(site);
  const tagline = page.locator('.signin-login h1 + .signin-tagline');
  const version = (JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')) as {version:string}).version;
  const readme = readFileSync(new URL('../README.md',import.meta.url),'utf8');
  for (const [language, direction, copy] of [
    ['he','rtl','רשימת קניות לאנשים וסוכנים'],
    ['en','ltr','The shopping list your agent can actually use.'],
  ]) {
    if (language==='en') await page.getByRole('button',{name:'Switch to English',exact:true}).click();
    await expect(page.locator('html')).toHaveAttribute('dir',direction);
    await expect(page).toHaveTitle(language==='he'?'סוּפְּרִים · רשימת הקניות שלי':'Supreme · My shopping list');
    await expect(tagline).toHaveText(copy);
    await expect(tagline).toHaveCSS('font-size','14px');
    await expect(tagline).toBeInViewport();
    await expect(page.locator('.shell > .app-version')).toHaveText(language==='he'?`גרסה ${version}`:`Version ${version}`);
    expect(readme.slice(0,500)).toContain(copy);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({path:testInfo.outputPath(`signin-tagline-${language}.png`)});
  }
});

test('startup uses normal loading until ready without a splash', async ({page, context}, testInfo) => {
  await server().connect(context);
  await context.addInitScript(({storageKey}) => {
    localStorage.setItem(storageKey, JSON.stringify('fixture-code-verifier'));
    Object.defineProperty(window,'sawSplash',{value:false,writable:true});
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if(node instanceof Element && (node.matches('.splash') || node.querySelector('.splash'))) Reflect.set(window,'sawSplash',true);
      }
    }).observe(document,{childList:true,subtree:true});
  }, {storageKey:`sb-${new URL(api).hostname.split('.')[0]}-auth-token-code-verifier`});
  let releaseToken: (()=>void)|undefined;
  let requested=false;
  await context.route(`${api}/auth/v1/token?grant_type=pkce`, async route => {
    if (route.request().method()==='OPTIONS') return route.fallback();
    requested=true;
    await new Promise<void>(release => { releaseToken=release; });
    return route.fulfill({status:400,json:{error:'invalid_grant'},headers:{'access-control-allow-origin':site}});
  });
  const signIn = page.getByRole('heading',{name:'כניסה',exact:true});
  const noSplash = () => expect.poll(() => page.evaluate(() => Reflect.get(window,'sawSplash'))).toBe(false);
  try {
    await page.goto(`${site}/?code=fixture-slow`,{waitUntil:'domcontentloaded'});
    await expect.poll(() => requested).toBe(true);
    await expect(page.getByRole('heading',{name:'מתחברים לרשימה…'})).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('רק רגע…');
    await expect(signIn).toHaveCount(0);
    await noSplash();
    await page.screenshot({path:testInfo.outputPath('startup-loading.png')});
    releaseToken?.();
    await expect(signIn).toBeVisible();
    await noSplash();
    await page.screenshot({path:testInfo.outputPath('startup-signin.png')});
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(signIn).toBeVisible();
    await noSplash();
  } finally { releaseToken?.(); }
});

test('shows the release version on sign-in and in the actions menu in Hebrew and English', async ({page, context, isMobile}, testInfo) => {
  const version=(JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')) as {version:string}).version;
  const backend=server();
  await backend.connect(context);
  if (isMobile) await page.setViewportSize({width:393,height:852});
  await page.goto(site);
  const signInVersion=page.locator('.shell > .app-version');
  await expect(signInVersion).toHaveText(`גרסה ${version}`);
  await expect(signInVersion.locator('bdi')).toHaveAttribute('dir','ltr');
  await login(page,partner);
  await expect(entry(page)).toBeVisible();
  const menuVersion=page.locator('.compact-top-menu .app-version');
  await expect(menuVersion).toBeHidden();
  await topMenu(page).click();
  await expect(menuVersion).toHaveText(`גרסה ${version}`);
  await expect(menuVersion).toBeVisible();
  await expect(menuVersion).toHaveCSS('font-size','11px');
  const menu=page.locator('.compact-top-menu .list-menu-panel');
  await expect(menu).toBeInViewport();
  await page.screenshot({path:testInfo.outputPath('release-version-he.png')});
  await page.getByRole('button',{name:'Switch to English',exact:true}).click();
  await topMenu(page).click();
  await expect(menuVersion).toHaveText(`Version ${version}`);
  await expect(menuVersion).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('release-version-en.png')});
});

test('a due habit rises in the bought list while a fresh purchase stays below', async ({context,page,isMobile}) => {
  const backend=server();
  const DAY=86400000, now=Date.now(), iso=(days:number)=>new Date(now-days*DAY).toISOString();
  const row=(name:string,generation:string,rank:number,lastBought:number|null,purchases:{quantity:number;note:string;unit:string;boughtAt:string}[],active=false)=>
    ({name,quantity:1,unit:'each',active,removed:false,generation,rank,lastBought,purchases});
  const weekly=[45,38,31,24,17,10].map(days=>({quantity:1,note:'',unit:'each',boughtAt:iso(days)}));
  const fresh=[38,31,24,17,10,1].map(days=>({quantity:1,note:'',unit:'each',boughtAt:iso(days)}));
  backend.snapshot.revision=41;
  backend.snapshot.items=[
    row('חלב','h-milk',1,40,weekly),
    row('דבש','h-honey',2,39,[{quantity:1,note:'',unit:'each',boughtAt:iso(2)}]),
    row('לחם','h-bread',3,41,fresh),
    row('ביצים','a-eggs',4,null,[],true),
  ];
  await backend.connect(context);
  if(isMobile) await page.setViewportSize({width:390,height:850});
  await login(page,buyer);
  const toggle=page.locator('button[aria-controls="history-items"]').first();
  if(await toggle.count() && await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
  const names=page.locator('#history-items .item-name');
  await expect(names).toHaveText(['חלב','לחם','דבש']);
  await expect(page.locator('#history-items .item-name', {hasText:'ביצים'})).toHaveCount(0);
});

test('past order cycles rank the bought list, damped by how long ago the last one was', async ({context,page,isMobile}) => {
  const backend=server();
  const DAY=86400000, now=Date.now(), iso=(days:number)=>new Date(now-days*DAY).toISOString();
  const plain={quantity:1,note:'',unit:'each'};
  const stamped=(days:number)=>({quantity:1,note:'',unit:'each',boughtAt:iso(days)});
  const row=(name:string,generation:string,rank:number,lastBought:number,purchases:object[])=>
    ({name,quantity:1,unit:'each',active:false,removed:false,generation,rank,lastBought,purchases});
  backend.snapshot.revision=41;
  backend.snapshot.items=[
    row('חלב','h-milk',1,40,[45,38,31,24,17,10].map(stamped)),
    row('לחמניות','h-buns',2,39,[plain,plain,stamped(1)]),
    row('עוגה','h-cake',3,38,[plain,plain,stamped(300)]),
    row('קפה','h-coffee',4,37,[plain,plain,plain,plain,plain]),
    row('שוקולד','h-choc',5,36,[plain]),
    row('לחם','h-bread',6,41,[38,31,24,17,10,1].map(stamped)),
    row('ביצים','a-eggs',7,0,[],),
  ];
  backend.snapshot.items[6].active=true;
  backend.snapshot.items[6].lastBought=null;
  await backend.connect(context);
  if(isMobile) await page.setViewportSize({width:390,height:850});
  await login(page,buyer);
  const toggle=page.locator('button[aria-controls="history-items"]').first();
  if(await toggle.count() && await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
  const names=page.locator('#history-items .item-name');
  // Three orders yesterday beat six weekly orders ten days overdue, which beat a
  // five-order item with no timestamps at all; a one-off stays at the bottom.
  await expect(names).toHaveText(['לחמניות','חלב','עוגה','קפה','לחם','שוקולד']);
});
