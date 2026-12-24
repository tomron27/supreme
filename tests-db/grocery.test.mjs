import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const owner = randomUUID(), otherMember = randomUUID(), outsider = randomUUID();
let listId;
before(async () => {
  // Supabase-managed roles, claims, and publication, recreated for local PostgreSQL.
  await db.exec(`create role authenticated; create role anon; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create publication supabase_realtime;`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000100_shared_list.sql', import.meta.url), 'utf8'));
  ({ id: listId } = (await db.query('select id from public.grocery_lists')).rows[0]);
  for (const user of [owner, otherMember, outsider]) await db.query('insert into auth.users values ($1)', [user]);
  for (const member of [owner, otherMember]) await db.query('insert into public.grocery_members values ($1, $2)', [listId, member]);
});
after(() => db.close());

async function as(user, run) {
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
    await db.exec(user ? 'set role authenticated' : 'set role anon');
    return await run();
  } finally { await db.exec('reset role'); }
}
const snapshot = async () => (await db.query('select public.grocery_snapshot() as data')).rows[0].data;
const apply = async (kind, name, opts = {}) => (await db.query(
  'select public.grocery_apply($1, $2, $3, $4, $5, $6) as data',
  [opts.id ?? randomUUID(), kind, name, opts.generation ?? null, opts.quantity ?? null, opts.note ?? null],
)).rows[0].data;

test('authorized household roles only; backend does not expose item table or direct list writes', async () => {
  await as(null, async () => {
    await assert.rejects(snapshot, { code: '42501' });
    await assert.rejects(() => apply('add', 'מנגו'), { code: '42501' });
  });
  await as(outsider, async () => {
    assert.equal(await snapshot(), null);
    assert.equal((await db.query('select id from public.grocery_lists')).rows.length, 0);
    await assert.rejects(() => apply('add', 'מנגו'), { code: '42501' });
  });
  await as(owner, async () => {
    assert.deepEqual(await snapshot(), { id: listId, revision: 0, items: [] });
    assert.deepEqual((await db.query('select user_id from public.grocery_members')).rows, [{ user_id: owner }]);
    await assert.rejects(() => db.query('update public.grocery_lists set revision = 9'), { code: '42501' });
    await assert.rejects(() => db.query('select * from supreme_private.items'), { code: '42501' });
    await assert.rejects(() => db.query('insert into public.grocery_members values ($1,$2)', [listId, outsider]), { code: '42501' });
  });
  assert.deepEqual((await db.query("select schemaname, tablename from pg_publication_tables where pubname='supabase_realtime'")).rows,
    [{ schemaname: 'public', tablename: 'grocery_lists' }]);
});

test('server updates are idempotent and concurrent stale writes do not touch a restored item', async () => {
  const name = 'לבנה';
  const addId = randomUUID(), buyId = randomUUID(), restoredId = randomUUID();
  await as(owner, async () => {
    const first = await apply('add', name, { id: addId });
    assert.equal(first.applied, true);
    assert.equal(first.snapshot.items[0].generation, addId);
    assert.equal(first.snapshot.revision, 1);
    assert.deepEqual(await apply('add', name, { id: addId }), first);
    await assert.rejects(() => apply('add', 'e\u0301'), { code: '22023' });
    await assert.rejects(() => apply('add', '  לבן'), { code: '22023' });
    await assert.rejects(() => apply('edit', name, { generation: addId, quantity: 0, note: '' }), { code: '22023' });
  });
  await as(otherMember, async () => {
    assert.equal((await apply('add', name)).applied, false);
    await apply('edit', name, { generation: addId, quantity: 4, note: 'חדש' });
  });
  await as(owner, async () => {
    const purchased = await apply('buy', name, { id: buyId, generation: addId });
    assert.equal(purchased.applied, true);
    assert.deepEqual(purchased.snapshot.items[0].purchases, [{ quantity: 4, note: 'חדש' }]);
    assert.equal((await apply('undo', name, { generation: buyId })).applied, false);
    assert.equal((await apply('add', name, { id: restoredId, generation: buyId })).applied, true);
  });
  await as(otherMember, async () => {
    assert.equal((await apply('edit', name, { generation: addId, quantity: 9, note: 'ישן' })).applied, false);
    assert.equal((await apply('buy', name, { generation: addId })).applied, false);
    assert.equal((await snapshot()).items[0].quantity, 4);
  });
  await as(owner, async () => {
    const removal = randomUUID();
    await apply('edit', name, { generation: restoredId, quantity: 7, note: '' });
    await apply('remove', name, { id: removal, generation: restoredId });
    const restored = await apply('add', name, { generation: removal });
    assert.equal(restored.snapshot.items[0].note, '');
    assert.equal(restored.snapshot.items[0].quantity, 7);
    assert.equal(restored.snapshot.items[0].purchases.length, 1);
    assert.equal((await apply('undo', name, { generation: removal })).applied, false);
    const again = await apply('buy', name, { id: buyId, generation: addId });
    assert.equal(again.applied, true);
    assert.equal(again.snapshot.items[0].purchases.length, 1);
    assert.equal(again.snapshot.items[0].active, true);
  });
});

test('each item retains exactly the 20 most recent purchase records and removal undo restores rank', async () => {
  const name = 'חלב';
  await as(owner, async () => {
    let result = await apply('add', name);
    const item = () => result.snapshot.items.find(row => row.name === name);
    const firstRank = item().rank;
    result = await apply('remove', name, { generation: item().generation });
    await apply('add', 'פסטה');
    result = await apply('undo', name, { generation: item().generation });
    assert.equal(item().rank, firstRank);
    for (let i = 1; i <= 22; i++) {
      result = await apply('edit', name, { generation: item().generation, quantity: i, note: `${i}` });
      result = await apply('buy', name, { generation: item().generation });
      if (i < 22) result = await apply('add', name, { generation: item().generation });
    }
    assert.deepEqual(item().purchases.map(entry => entry.quantity), Array.from({ length: 20 }, (_, i) => 22 - i));
  });
});
