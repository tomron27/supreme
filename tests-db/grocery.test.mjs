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
  for (const migration of ['20261224000100_shared_list.sql', '20261224000200_history_edit_units.sql', '20261224000300_diagnostics.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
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
  'select public.grocery_apply($1, $2, $3, $4, $5, $6, $7, $8) as data',
  [opts.id ?? randomUUID(), kind, name, opts.generation ?? null, opts.quantity ?? null, opts.note ?? null, opts.newName ?? null, opts.unit ?? 'each'],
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
    assert.deepEqual(purchased.snapshot.items[0].purchases, [{ quantity: 4, note: 'חדש', unit: 'each' }]);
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


test('rename keeps purchases, historical edits set last metadata, and hard deletion clears both', async () => {
  const name = 'גבינה';
  const renamed = 'גבינת שמנת';
  const obj = (result, key) => result.snapshot.items.find(item => item.name === key);
  let generation;
  await as(owner, async () => {
    const created = await apply('add', name);
    generation = obj(created, name).generation;
    await assert.rejects(() => apply('edit', name, { generation, quantity: .5, unit: 'each', note: '' }), { code: '22023' });
    await assert.rejects(() => apply('edit', name, { generation, quantity: .0001, unit: 'kg', note: '' }), { code: '22023' });
    const update = await apply('edit', name, { generation, quantity: .75, note: 'במבצע', unit: 'kg' });
    assert.equal(obj(update, name).quantity, .75);
    assert.equal(obj(update, name).unit, 'kg');
    assert.equal((await apply('edit_history', name, { generation, quantity: 1, note: '' })).applied, false);
    const bought = await apply('buy', name, { generation });
    generation = obj(bought, name).generation;
  });
  await as(otherMember, async () => {
    await apply('add', 'גבינה לבנה');
    const collision = await apply('edit_history', name, { generation, quantity: .4, note: '', unit: 'kg', newName: 'גבינה לבנה' });
    assert.equal(collision.applied, false);
    const historical = await apply('edit_history', name, { generation, quantity: .5, note: 'פרוס', unit: 'kg', newName: renamed });
    assert.equal(historical.applied, true);
    assert.equal(obj(historical, name), undefined);
    assert.deepEqual(obj(historical, renamed).purchases, [{ quantity: .75, note: 'במבצע', unit: 'kg' }]);
    assert.equal((await apply('add', renamed, { generation })).applied, false);
    generation = obj(historical, renamed).generation;
    const restored = await apply('add', renamed, { generation });
    assert.equal(obj(restored, renamed).quantity, .5);
    assert.equal(obj(restored, renamed).note, 'פרוס');
    generation = obj(restored, renamed).generation;
  });
  await as(owner, async () => {
    const removal = await apply('remove', renamed, { generation });
    assert.equal(obj(removal, renamed).purchases.length, 1);
    generation = obj(removal, renamed).generation;
    const deleted = await apply('delete_history', renamed, { generation });
    assert.equal(obj(deleted, renamed), undefined);
    const fresh = await apply('add', renamed);
    assert.equal(obj(fresh, renamed).quantity, 1);
    assert.equal(obj(fresh, renamed).unit, 'each');
    assert.deepEqual(obj(fresh, renamed).purchases, []);
  });
  assert.equal((await db.query('select * from supreme_private.purchases where name in ($1,$2)', [name, renamed])).rows.length, 0);
});


test('private diagnostics persist bounded, redacted client and commit events', async () => {
  const operationId = randomUUID(), eventId = randomUUID();
  const raw = 'private grocery payload';
  const events = [{ id: eventId, operationId, time: new Date().toISOString(), event: 'list.write', action: 'add', outcome: 'applied',
    email: 'not-a-real-address@example.invalid', note: raw, unexpected: raw },
    { id: randomUUID(), time: new Date().toISOString(), event: raw },
    { id: randomUUID(), time: new Date().toISOString(), event: 'list.write', errorCode: raw }];
  const record = (batch, build = 'local') => db.query('select public.supreme_record_diagnostics($1::jsonb,$2)', [JSON.stringify(batch), build]);
  await as(null, () => assert.rejects(() => record(events), { code: '42501' }));
  await as(outsider, () => assert.rejects(() => record(events), { code: '42501' }));
  await as(owner, async () => {
    await assert.rejects(() => db.query('select * from supreme_private.diagnostic_events'), { code: '42501' });
    await assert.rejects(() => record(Array(41).fill(events[0])), { code: '22023' });
    await assert.rejects(() => record(events, raw), { code: '22023' });
    await apply('add', 'לחם בדיקה', { id: operationId });
    await apply('add', 'לחם בדיקה', { id: operationId });
    await record(events);
    await record(events);
  });
  const logs = (await db.query('select * from supreme_private.diagnostic_events where operation_id = $1 order by source', [operationId])).rows;
  assert.equal(logs.length, 2);
  assert.equal(logs.find(row => row.source === 'database').outcome, 'applied');
  assert.equal(logs.find(row => row.source === 'client').action_kind, 'add');
  for (const literal of [raw, 'לחם בדיקה', 'not-a-real-address@example.invalid']) assert.ok(!JSON.stringify(logs).includes(literal));
  await db.exec("insert into supreme_private.diagnostic_events(source,event_id,event_kind,received_at) values('database',gen_random_uuid(),'expired',now() - interval '15 days');");
  await db.exec("insert into supreme_private.diagnostic_events(source,event_id,event_kind) select 'database',gen_random_uuid(),'for-cap-test' from generate_series(1,4005);");
  await as(owner, () => record([]));
  const summary = (await db.query("select count(*)::int as count, count(*) filter(where event_kind='expired')::int as expired from supreme_private.diagnostic_events")).rows[0];
  assert.deepEqual(summary, { count: 4000, expired: 0 });
});
