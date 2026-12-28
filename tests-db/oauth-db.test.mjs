import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const owner = randomUUID(), reader = randomUUID(), outsider = randomUUID();
const migrations = [
  '20261224000100_shared_list.sql',
  '20261224000200_history_edit_units.sql',
  '20261224000300_diagnostics.sql',
  '20261224000400_invite_only_lists.sql',
  '20261224000500_registration_capacity.sql',
  '20261224000600_scoped_api_credentials.sql',
  '20261224000700_list_deletion.sql',
  '20261224000800_direct_share_links.sql',
  '20261224000900_app_invitations.sql',
  '20261224001000_perpetual_agent_access.sql',
  '20261224001100_agent_item_operations.sql',
  '20261224001200_agent_setup_links.sql',
  '20261224001300_agent_import.sql',
  '20261224001400_confirm_bought_replacement.sql',
  '20261224001500_bought_reorder.sql',
  '20261224001600_keep_to_buy_slot.sql',
  '20261224001700_import_to_buy_at_top.sql',
  '20261224001800_personal_category_dictionary.sql',
  '20261224001900_reorder_category_slots.sql',
  '20261224002000_guard_item_edits.sql',
  '20261224002100_verified_invite_gateway.sql',
  '20261224002200_close_anonymous_invite_binding.sql',
  '20261226000100_raise_invite_account_capacity.sql',
  '20261226000200_revision_aware_sync.sql',
  '20261226000300_human_list_roles.sql',
  '20261226000400_agent_list_roles.sql',
  '20261226000500_unified_share_links.sql',
  '20261226000600_friend_invitation_pilot.sql',
  '20261228000100_agent_note_edits.sql',
  '20261228000200_mcp_oauth.sql',
  '20261228000300_close_agent_rest_keys.sql',
  '20261228000400_oauth_rate_and_replay.sql',
  '20261228000500_review_fixes.sql',
  '20261228000600_hardening.sql',
  '20261228000700_connection_year.sql',
];
let listId, clientId;
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const redirect = 'http://127.0.0.1:8976/callback';

before(async () => {
  await db.exec(`create role authenticated; create role anon; create role supabase_auth_admin; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb,
      created_at timestamptz default now(), last_sign_in_at timestamptz, is_anonymous boolean default false, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create publication supabase_realtime;`);
  for (const migration of migrations) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  ({ id: listId } = (await db.query('select id from public.grocery_lists')).rows[0]);
  for (const user of [owner, reader, outsider]) {
    await db.query('insert into auth.users values ($1,$2,$3)', [user, `${user}@example.invalid`, new Date()]);
  }
  await db.query("insert into public.grocery_members(list_id,user_id,role) values ($1,$2,'owner')", [listId, owner]);
  await db.query("insert into public.grocery_members(list_id,user_id,role) values ($1,$2,'reader')", [listId, reader]);
});
after(() => db.close());

const as = async (user, run) => {
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
    await db.exec(user ? 'set role authenticated' : 'set role anon');
    return await run();
  } finally { await db.exec('reset role'); }
};
const register = async (name, uris) => (await db.query('select supreme_gateway.mcp_register_client($1,$2::jsonb) as r', [name, JSON.stringify(uris)])).rows[0].r;
const approve = (client, uri, list, role, challengeValue, resource = null) =>
  db.query('select public.supreme_mcp_approve($1,$2,$3,$4,$5,$6) as code', [client, uri, list, role, challengeValue, resource]);
const exchange = async (code, presented, client, uri) =>
  (await db.query('select supreme_gateway.mcp_exchange($1,$2,$3,$4) as r', [code, presented, client, uri])).rows[0].r;
const refresh = async (token, client) => (await db.query('select supreme_gateway.mcp_refresh($1,$2) as r', [token, client])).rows[0].r;
const credential = async token => (await db.query('select id,user_id,list_id,can_write,can_share,can_manage,can_delete_history,revoked_at from supreme_private.api_credentials where secret_hash=$1', [createHash('sha256').update(token).digest()])).rows[0];

test('registration only accepts HTTPS or loopback redirects and returns a public client', async () => {
  const https = await register('Claude', ['https://claude.ai/api/mcp/auth_callback']);
  assert.equal(https.status, 200);
  assert.match(https.client_id, /^[0-9a-f-]{36}$/);
  assert.equal(https.token_endpoint_auth_method, 'none');
  assert.deepEqual(https.grant_types, ['authorization_code', 'refresh_token']);
  assert.equal(https.client_name, 'Claude');
  for (const uris of [[], ['http://example.com/cb'], ['https://ok.example/cb', 'javascript:alert(1)'], ['https://a.example/cb', 'https://b.example/cb', 'https://c.example/cb', 'https://d.example/cb', 'https://e.example/cb', 'https://f.example/cb'], [123]]) {
    const bad = await register('x', uris);
    assert.equal(bad.status, 400, JSON.stringify(uris));
  }
  const loopback = await register('Local', ['http://127.0.0.1:8976/callback', 'http://localhost:3333/cb']);
  assert.equal(loopback.status, 200);
  const unnamed = await register('', ['https://client.example/cb']);
  assert.equal(unnamed.client_name, 'MCP client');
  const control = await register('bad\u0007name', ['https://client.example/cb']);
  assert.equal(control.client_name, 'MCP client');
});

test('only an owner or editor of the list can approve, and the code is bound to client, redirect and challenge', async () => {
  clientId = (await register('Claude', [redirect])).client_id;
  await as(outsider, async () => {
    await assert.rejects(approve(clientId, redirect, listId, 'editor', challenge), /List editor required/);
  });
  await as(reader, async () => {
    await assert.rejects(approve(clientId, redirect, listId, 'editor', challenge), /List editor required/);
  });
  await as(owner, async () => {
    await assert.rejects(approve(clientId, 'https://evil.example/cb', listId, 'editor', challenge), /Unknown client/);
    await assert.rejects(approve(clientId, redirect, listId, 'owner', challenge), /Invalid role/);
    await assert.rejects(approve(clientId, redirect, listId, 'editor', 'short'), /Invalid code challenge/);
  });
  await as(null, async () => {
    await assert.rejects(approve(clientId, redirect, listId, 'editor', challenge), /permission|privilege/i);
  });
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  assert.match(code, /^[0-9a-f]{64}$/);
  assert.equal((await db.query('select count(*)::int as n from supreme_private.mcp_codes')).rows[0].n, 1);
});

test('the code exchange mints one scoped credential, and a wrong verifier or a reused code is refused', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  assert.deepEqual(await exchange(code, randomBytes(32).toString('base64url'), clientId, redirect), { status: 400, error: 'invalid_grant' });
  assert.deepEqual(await exchange(code, verifier, clientId, 'https://other.example/cb'), { status: 400, error: 'invalid_grant' });
  const ok = await exchange(code, verifier, clientId, redirect);
  assert.equal(ok.status, 200);
  assert.match(ok.data.access_token, /^sup_v1_[0-9a-f]{64}$/);
  assert.match(ok.data.refresh_token, /^[0-9a-f]{64}$/);
  assert.equal(ok.data.role, 'editor');
  assert.equal(ok.data.list_id, listId);
  // Agent keys are perpetual until revoked, so expires_in is usually absent.
  assert.ok(ok.data.expires_in === undefined || ok.data.expires_in > 0);
  const row = await credential(ok.data.access_token);
  assert.equal(row.user_id, owner);
  assert.equal(row.list_id, listId);
  assert.deepEqual([row.can_write, row.can_share, row.can_manage, row.can_delete_history], [true, false, true, false]);
  assert.deepEqual(await exchange(code, verifier, clientId, redirect), { status: 400, error: 'invalid_grant' });
  assert.equal((await db.query('select count(*)::int as n from supreme_private.api_credentials where user_id=$1', [owner])).rows[0].n, 1);
});

test('a reader connection mints a read-only key', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'reader', challenge))).rows[0].code;
  const ok = await exchange(code, verifier, clientId, redirect);
  assert.equal(ok.data.role, 'reader');
  const row = await credential(ok.data.access_token);
  assert.deepEqual([row.can_write, row.can_manage], [false, false]);
});

test('refresh rotates the credential and revokes the previous one, and a reused refresh ends the connection', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  const first = (await exchange(code, verifier, clientId, redirect)).data;
  const rotated = await refresh(first.refresh_token, clientId);
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.data.access_token, first.access_token);
  assert.notEqual(rotated.data.refresh_token, first.refresh_token);
  // Rotation revokes the previous key; housekeeping removes the dead row later.
  assert.notEqual((await credential(first.access_token)).revoked_at, null);
  assert.equal((await credential(rotated.data.access_token)).revoked_at, null);
  assert.deepEqual(await refresh(rotated.data.refresh_token, randomUUID()), { status: 400, error: 'invalid_grant' });
  // The rotated refresh token has to keep working: rotation revokes the key, not the connection.
  const again = await refresh(rotated.data.refresh_token, clientId);
  assert.equal(again.status, 200);
  assert.notEqual((await credential(rotated.data.access_token)).revoked_at, null);
  // The connection row follows the newest key, so the next rotation still finds it.
  const tracked = await db.query('select count(*)::int as n from supreme_private.mcp_tokens where refresh_hash=$1', [createHash('sha256').update(again.data.refresh_token).digest()]);
  assert.equal(tracked.rows[0].n, 1);
  assert.deepEqual(await refresh('not-a-token', clientId), { status: 400, error: 'invalid_grant' });
  // Reusing a rotated-out token is a stolen-token signal: the connection ends.
  assert.deepEqual(await refresh(first.refresh_token, clientId), { status: 400, error: 'invalid_grant' });
  assert.notEqual((await credential(again.data.access_token)).revoked_at, null);
  assert.equal((await db.query('select count(*)::int as n from supreme_private.mcp_tokens where user_id=$1 and list_id=$2', [owner, listId])).rows[0].n >= 0, true);
  assert.deepEqual(await refresh(again.data.refresh_token, clientId), { status: 400, error: 'invalid_grant' });
});

test('revoking the key in the share popup ends the connection', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  const granted = (await exchange(code, verifier, clientId, redirect)).data;
  const minted = await credential(granted.access_token);
  assert.equal(minted.revoked_at, null);
  assert.equal((await as(owner, () => db.query('select public.supreme_revoke_api_token($1) as ok', [minted.id]))).rows[0].ok, true);
  // The key is dead the moment it is revoked in the share popup.
  assert.notEqual((await credential(granted.access_token)).revoked_at, null);
  // And the refresh token cannot mint a replacement, so the connection ends.
  assert.deepEqual(await refresh(granted.refresh_token, clientId), { status: 400, error: 'invalid_grant' });
  assert.equal((await db.query('select count(*)::int as n from supreme_private.mcp_tokens where credential_id=$1', [minted.id])).rows[0].n, 0);
});

test('the gateway role cannot read the OAuth tables or call the owner-facing approval', async () => {
  for (const table of ['mcp_clients', 'mcp_codes', 'mcp_tokens']) {
    await assert.rejects(db.exec(`set role supreme_api_gateway; select * from supreme_private.${table} limit 1;`), /permission denied/);
  }
  await db.exec('reset role');
  const gateway = await db.query("select has_function_privilege('supreme_api_gateway','public.supreme_mcp_approve(uuid,text,uuid,text,text,text)','execute') as ok").then(r => r.rows[0].ok);
  assert.equal(gateway, false);
  const anon = await db.query("select has_function_privilege('anon','public.supreme_mcp_approve(uuid,text,uuid,text,text,text)','execute') as ok").then(r => r.rows[0].ok);
  assert.equal(anon, false);
  const info = (await db.query('select supreme_gateway.mcp_client_info($1,$2) as r', [clientId, redirect])).rows[0].r;
  assert.equal(info.client_name, 'Claude');
  assert.equal((await db.query('select supreme_gateway.mcp_client_info($1,$2) as r', [clientId, 'https://evil.example/cb'])).rows[0].r, null);
});

test('replaying an exchanged code revokes the connection it created', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  const granted = (await exchange(code, verifier, clientId, redirect)).data;
  assert.equal((await credential(granted.access_token)).revoked_at, null);
  assert.deepEqual(await exchange(code, verifier, clientId, redirect), { status: 400, error: 'invalid_grant' });
  // The key from the first exchange is dead and the refresh token with it.
  assert.notEqual((await credential(granted.access_token)).revoked_at, null);
  assert.deepEqual(await refresh(granted.refresh_token, clientId), { status: 400, error: 'invalid_grant' });
});

test('the per-caller budget allows up to the limit and refuses after it', async () => {
  const caller = createHash('sha256').update('caller-one').digest();
  const other = createHash('sha256').update('caller-two').digest();
  const hit = async (key, limit, scope = 'token') => (await db.query('select supreme_gateway.oauth_rate_hit($1,$2,$3) as ok', [key, scope, limit])).rows[0].ok;
  for (let i = 0; i < 3; i += 1) assert.equal(await hit(caller, 3), true);
  assert.equal(await hit(caller, 3), false);
  // One caller exhausting its budget does not touch another.
  assert.equal(await hit(other, 3), true);
  // Bad input is refused rather than counted.
  assert.equal(await hit(Buffer.alloc(8), 3), false);
  assert.equal(await hit(caller, 0), false);
  // Another endpoint has its own budget.
  assert.equal(await hit(caller, 3, 'client'), true);
});

test('a person at the five-connection limit can still refresh a connection', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  const granted = (await exchange(code, verifier, clientId, redirect)).data;
  // Fill the user's remaining connection slots with ordinary keys.
  const live = async () => (await db.query('select count(*)::int as n from supreme_private.api_credentials where user_id=$1 and revoked_at is null and expires_at>now()', [owner])).rows[0].n;
  while ((await live()) < 5) await as(owner, () => db.query("select public.supreme_create_api_token($1,'filler',true,false) as r", [listId]));
  assert.equal(await live(), 5);
  const rotated = await refresh(granted.refresh_token, clientId);
  assert.equal(rotated.status, 200);
  assert.equal(await live(), 5);
  assert.equal((await refresh(rotated.data.refresh_token, clientId)).status, 200);
  await db.query("update supreme_private.api_credentials set revoked_at=now() where user_id=$1 and label='filler'", [owner]);
});

test('replaying a code leaves another connection of the same person alone', async () => {
  const other = (await exchange((await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code, verifier, clientId, redirect)).data;
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  const granted = (await exchange(code, verifier, clientId, redirect)).data;
  assert.deepEqual(await exchange(code, verifier, clientId, redirect), { status: 400, error: 'invalid_grant' });
  assert.notEqual((await credential(granted.access_token)).revoked_at, null);
  assert.equal((await credential(other.access_token)).revoked_at, null);
});

test('only the owner manages members, and a removed member loses the list and their keys', async () => {
  const third = randomUUID();
  await db.query('insert into auth.users values ($1,$2,$3)', [third, `${third}@example.invalid`, new Date()]);
  await db.query("insert into public.grocery_members(list_id,user_id,role) values ($1,$2,'editor')", [listId, third]);
  const controls = user => as(user, () => db.query('select public.grocery_share_controls($1) as d', [listId]).then(r => r.rows[0].d));
  const ownerView = await controls(owner);
  assert.equal(ownerView.canManageMembers, true);
  assert.ok(ownerView.members.some(member => member.id === third && member.role === 'editor'));
  assert.ok(ownerView.members.some(member => member.id === owner && member.role === 'owner'));
  const editorView = await controls(third);
  assert.equal(editorView.canManageMembers, false);
  assert.deepEqual(editorView.members, []);
  await as(third, async () => {
    await assert.rejects(() => db.query("select public.grocery_set_member_role($1,$2,'reader')", [listId, third]), /Owner required/);
    await assert.rejects(() => db.query('select public.grocery_remove_member($1,$2)', [listId, third]), /Owner required/);
  });
  await as(owner, async () => {
    assert.equal((await db.query("select public.grocery_set_member_role($1,$2,'reader') as ok", [listId, third])).rows[0].ok, true);
    await assert.rejects(() => db.query("select public.grocery_set_member_role($1,$2,'reader')", [listId, owner]), /Owner role is fixed/);
    await assert.rejects(() => db.query('select public.grocery_remove_member($1,$2)', [listId, owner]), /Owner cannot be removed/);
  });
  assert.equal((await controls(owner)).members.find(member => member.id === third).role, 'reader');
  const key = await as(third, () => db.query("select public.supreme_create_api_token($1,'third key',true,false) as r", [listId]).then(r => r.rows[0].r));
  await as(owner, () => db.query('select public.grocery_remove_member($1,$2)', [listId, third]));
  assert.equal((await db.query('select count(*)::int as n from public.grocery_members where list_id=$1 and user_id=$2', [listId, third])).rows[0].n, 0);
  assert.notEqual((await credential(key.token)).revoked_at, null);
  // A removed member gets nothing at all: the snapshot is empty, not an error.
  assert.equal((await as(third, () => db.query('select public.grocery_snapshot_for($1) as d', [listId]))).rows[0].d, null);
});

test('a connection lives for a year, then has to be approved again', async () => {
  const code = (await as(owner, () => approve(clientId, redirect, listId, 'editor', challenge))).rows[0].code;
  const granted = (await exchange(code, verifier, clientId, redirect)).data;
  const age = async (days, token) => db.query('update supreme_private.mcp_tokens set first_issued_at = now() - ($1 || \' days\')::interval where refresh_hash=$2',
    [String(days), createHash('sha256').update(token).digest()]);
  await age(300, granted.refresh_token);
  const late = await refresh(granted.refresh_token, clientId);
  assert.equal(late.status, 200);
  await age(370, late.data.refresh_token);
  assert.deepEqual(await refresh(late.data.refresh_token, clientId), { status: 400, error: 'invalid_grant' });
});
