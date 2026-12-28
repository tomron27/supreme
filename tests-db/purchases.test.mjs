import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  '20261228000800_bought_at.sql',
];
let listId;
before(async () => {
  await db.exec(`create role authenticated; create role anon; create role supabase_auth_admin; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb,
      created_at timestamptz default now(), last_sign_in_at timestamptz, is_anonymous boolean default false, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create publication supabase_realtime;`);
  for (const migration of migrations) await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  ({ id: listId } = (await db.query('select id from public.grocery_lists')).rows[0]);
  for (const user of [owner, reader]) {
    await db.query('insert into auth.users values ($1,$2,$3)', [user, `${user}@example.invalid`, new Date()]);
  }
  await db.query("insert into public.grocery_members(list_id,user_id,role) values ($1,$2,'owner')", [listId, owner]);
});
after(() => db.close());

const as = async (user, run) => {
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
    await db.exec(user ? 'set role authenticated' : 'set role anon');
    return await run();
  } finally { await db.exec('reset role'); }
};
const apply = (kind, name, extra = {}) => as(owner, () => db.query(
  'select public.grocery_apply($1,$2,$3,$4,$5,$6,$7,$8) as data',
  [randomUUID(), kind, name, extra.generation ?? null, extra.quantity ?? null, extra.note ?? null, extra.newName ?? null, extra.unit ?? 'each']).then(r => r.rows[0].data));
const snapshot = async () => (await as(owner, () => db.query('select public.grocery_snapshot() as data'))).rows[0].data;

test('a bought item records when it left the list', async () => {
  await apply('add', 'Milk');
  const added = (await snapshot()).items.find(item => item.name === 'Milk');
  await apply('buy', 'Milk', { generation: added.generation });
  const row = (await db.query("select bought_at from supreme_private.purchases where name='Milk'")).rows[0];
  assert.ok(row.bought_at instanceof Date || typeof row.bought_at === 'string');
  const item = (await snapshot()).items.find(entry => entry.name === 'Milk');
  assert.ok(item.purchases[0].boughtAt, 'the snapshot carries the stamp');
});

test('an item removed by mistake is not in the bought history', async () => {
  await apply('add', 'Bread');
  const added = (await snapshot()).items.find(item => item.name === 'Bread');
  const result = await apply('remove', 'Bread', { generation: added.generation });
  assert.equal(result.applied, true);
  const item = (await snapshot()).items.find(entry => entry.name === 'Bread');
  assert.equal(item.active, false);
  assert.equal(item.lastBought, null);
  assert.deepEqual(item.purchases, []);
  assert.equal((await db.query("select count(*)::int as n from supreme_private.purchases where name='Bread'")).rows[0].n, 0);
});
