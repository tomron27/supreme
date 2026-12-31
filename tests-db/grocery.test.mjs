import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const owner = randomUUID(), otherMember = randomUUID(), outsider = randomUUID(), unconfirmed = randomUUID();
const emails = new Map([[owner,'owner@example.invalid'],[otherMember,'member@example.invalid'],[outsider,'invitee@example.invalid'],[unconfirmed,'unconfirmed@example.invalid']]);
let listId;
before(async () => {
  // Supabase-managed roles, claims, and publication, recreated for local PostgreSQL.
  await db.exec(`create role authenticated; create role anon; create role supabase_auth_admin; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    create publication supabase_realtime;`);
  for (const migration of ['20261224000100_shared_list.sql', '20261224000200_history_edit_units.sql', '20261224000300_diagnostics.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  ({ id: listId } = (await db.query('select id from public.grocery_lists')).rows[0]);
  for (const [user,email] of emails) await db.query('insert into auth.users values ($1,$2,$3)', [user,email,user === unconfirmed ? null : new Date()]);
  await db.query('insert into public.grocery_members values ($1, $2)', [listId, owner]);
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000400_invite_only_lists.sql', import.meta.url), 'utf8'));
  await db.query('insert into public.grocery_members(list_id,user_id) values ($1,$2)',[listId,otherMember]);
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001400_confirm_bought_replacement.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001500_bought_reorder.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001600_keep_to_buy_slot.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001800_personal_category_dictionary.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL("../supabase/migrations/20261224001900_reorder_category_slots.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL('../supabase/migrations/20261224002000_guard_item_edits.sql', import.meta.url), 'utf8'));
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

async function scalar(sql, args = []) { return (await db.query(sql, args)).rows[0].data; }
const directory = () => scalar('select public.grocery_list_directory() data');
const create = title => scalar('select public.grocery_create_list($1) data', [title]);
const invite = (list,email) => scalar('select public.grocery_create_invite($1,$2) data', [list,email]);
const accept = code => scalar('select public.grocery_accept_invite($1) data', [code]);
const snapFor = list => scalar('select public.grocery_snapshot_for($1) data', [list]);
const writeFor = (list, kind, name, options = {}) => scalar('select public.grocery_apply_for($1,$2,$3,$4,$5,null,null,null,\'each\',$6,$7) data',
  [list, options.id ?? randomUUID(), kind, name, options.generation ?? null, options.before ?? null, options.beforeGeneration ?? null]);
const order = snapshot => [...snapshot.items].filter(row => row.active).sort((a,b) => b.rank-a.rank).map(i => i.name);
const hook = (email,provider) => scalar('select public.supreme_before_user_created($1::jsonb) data', [{ user: { email, app_metadata: { provider } } }]);

test('invite-only accounts and sharing are separate, email-bound and owner-controlled', async () => {
  let shared, code, revokeCode;
  await as(null, async () => {
    await assert.rejects(directory, {code:'42501'});
    await assert.rejects(() => create('Public'), {code:'42501'});
    await assert.rejects(() => hook(emails.get(outsider), 'google'), {code:'42501'});
  });
  await as(outsider, async () => {
    assert.deepEqual(await directory(), []);
    await assert.rejects(() => create('Uninvited'), {code:'42501'});
  });
  await as(owner, async () => {
    assert.equal((await directory())[0].role, 'owner');
    shared = await create(' Shared shopping ');
    const own = (await directory()).find(l => l.id === shared);
    assert.deepEqual(own, {id:shared, name:'Shared shopping', legacy:false, role:'owner'});
    code = await invite(shared,'  INVITEE@example.invalid ');
    assert.equal(await invite(shared,emails.get(outsider)),code);
    const unsigned = await invite(shared,emails.get(unconfirmed));
    await assert.rejects(() => db.query('select * from supreme_private.list_invites'), {code:'42501'});
    revokeCode = await invite(shared, 'revoked@example.invalid');
    assert.equal(await scalar('select public.grocery_revoke_invite($1,$2) data',[shared,revokeCode]),true);
    await writeFor(shared,'add','Apples');
    assert.equal((await snapshot()).id,listId);
    assert.notEqual(unsigned, code);
  });
  await db.exec('set role supabase_auth_admin');
  try {
    assert.deepEqual(await hook(emails.get(outsider),'google'), {});
    assert.equal((await hook(emails.get(outsider),'email')).error.http_code,403);
    assert.equal((await hook('stranger@example.invalid','google')).error.http_code,403);
    assert.equal((await hook('revoked@example.invalid','google')).error.http_code,403);
  } finally { await db.exec('reset role'); }
  await as(otherMember, async () => {
    await assert.rejects(() => accept(code), {code:'42501'});
    await assert.rejects(() => invite(shared,emails.get(otherMember)), {code:'42501'});
    assert.equal(await snapFor(shared),null);
    await assert.rejects(() => writeFor(shared,'add','No access'),{code:'42501'});
    assert.deepEqual((await db.query('select id from public.grocery_lists where id=$1',[shared])).rows,[]);
  });
  const pending = await scalar('select code data from supreme_private.list_invites where email=$1',[emails.get(unconfirmed)]);
  await as(unconfirmed, async () => { await assert.rejects(() => accept(pending), {code:'42501'}); });
  let separate;
  await as(outsider, async () => {
    await assert.rejects(() => accept(revokeCode),{code:'42501'});
    assert.equal(await accept(code),shared);
    assert.equal(await accept(code),shared);
    assert.equal((await directory())[0].role,'editor');
    assert.equal((await snapFor(shared)).items[0].name,'Apples');
    await assert.rejects(() => invite(shared,'fourth@example.invalid'),{code:'42501'});
    separate = await create('Separate list');
    await writeFor(separate,'add','Private tomatoes');
    assert.equal(await snapFor(listId),null);
    assert.equal(await snapshot(),null);
  });
  await as(owner, async () => {
    assert.equal(await snapFor(separate),null);
    assert.ok(!(await directory()).some(l => l.id === separate));
    await assert.rejects(() => writeFor(separate,'add','Not mine'), {code:'42501'});
  });
});

test('manual order prepends new items and is shared within one list, not across lists', async () => {
  let isolated;
  await as(owner, async () => {
    isolated = await create('Aisles');
    await writeFor(isolated,'add','Fruit');
    await writeFor(isolated,'add','Milk');
    const initial = (await writeFor(isolated,'add','Rice')).snapshot;
    assert.deepEqual(order(initial),['Rice','Milk','Fruit']);
    const milk = initial.items.find(i => i.name === 'Milk');
    const rice = initial.items.find(i => i.name === 'Rice');
    const opts = {id:randomUUID(),generation:rice.generation,before:'Milk',beforeGeneration:milk.generation};
    const moved = await writeFor(isolated,'move','Rice',opts);
    assert.deepEqual(order(moved.snapshot),['Rice','Milk','Fruit']);
    assert.deepEqual(await writeFor(isolated,'move','Rice',opts),moved);
    assert.equal((await writeFor(isolated,'move','Fruit',{generation:randomUUID()})).applied,false);
  });
  const share = await as(owner, () => invite(isolated,emails.get(otherMember)));
  await as(otherMember, async () => {
    assert.equal(await accept(share),isolated);
    const view = await snapFor(isolated);
    assert.deepEqual(order(view),['Rice','Milk','Fruit']);
    const rice = view.items.find(i=>i.name === 'Rice');
    await writeFor(isolated,'buy','Rice',{generation:rice.generation});
    const rest = await snapFor(isolated);
    assert.deepEqual(order(rest),['Milk','Fruit']);
    const milk = rest.items.find(i=>i.name === 'Milk');
    assert.equal((await writeFor(isolated,'move','Milk',{generation:milk.generation,before:'Rice',beforeGeneration:rice.generation})).applied,false);
  });
  await as(owner, async () => {
    const view = await snapFor(isolated);
    assert.deepEqual(order(view),['Milk','Fruit']);
    assert.ok(view.items.find(i=>i.name==='Rice')?.lastBought);
    assert.ok(!(await snapshot()).items.some(i=>i.name==='Rice'));
  });
});

test('registration capacity is enforced at actual Auth insertion; admin and onboarding are separate', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000500_registration_capacity.sql', import.meta.url), 'utf8'));
  await db.query('insert into supreme_private.app_admins(email,may_onboard) values ($1,true),($2,false)', [emails.get(owner),emails.get(otherMember)]);
  const capacity = () => scalar('select public.supreme_registration_status() data');
  const newEmail = 'future-member@example.invalid';
  let adminList, ownerList;
  await as(otherMember, async () => {
    assert.deepEqual(await capacity(), {limit:10,registered:4,mayOnboard:false});
    adminList = await create('Admin private list');
    await assert.rejects(() => invite(adminList,newEmail), {code:'42501'});
    assert.ok(await invite(adminList,emails.get(outsider)));
    await assert.rejects(() => db.query('select * from supreme_private.account_capacity'), {code:'42501'});
  });
  await as(owner, async () => {
    assert.deepEqual(await capacity(), {limit:10,registered:4,mayOnboard:true});
    assert.equal(await snapFor(adminList),null);
    ownerList=await create('Onboarding list');
    assert.ok(await invite(ownerList,newEmail));
  });
  await as(outsider, async () => {
    assert.equal(await capacity(),null);
    await assert.rejects(() => invite(ownerList,newEmail), {code:'42501'});
  });
  assert.deepEqual(await hook(newEmail,'google'), {});
  assert.equal((await hook(newEmail,'email')).error.http_code,403);
  assert.equal((await hook('outsider@example.invalid','google')).error.http_code,403);
  await db.query("insert into auth.users values ($1,$2,now()) on conflict do nothing", [owner,emails.get(owner)]);
  await as(owner, async () => assert.equal((await capacity()).registered,4));
  const filler=[];
  for (let i=0;i<6;i++) {
    const id=randomUUID(); filler.push(id);
    await db.query('insert into auth.users values ($1,$2,now())',[id,`slot${i}@example.invalid`]);
  }
  await as(otherMember, async () => assert.equal((await capacity()).registered,10));
  assert.equal((await hook(newEmail,'google')).error.http_code,403);
  await assert.rejects(() => db.query('insert into auth.users values ($1,$2,now())',[randomUUID(),newEmail]), {code:'23514'});
  assert.equal(await scalar('select count(*)::int data from auth.users'),10);
  await db.query('delete from auth.users where id=$1',[filler[0]]);
  assert.deepEqual(await hook(newEmail,'google'),{});
  const newcomer=randomUUID();
  await db.query('insert into auth.users values ($1,$2,now())',[newcomer,newEmail]);
  await as(owner, async () => assert.equal((await capacity()).registered,10));
  await db.query('delete from auth.users where id=any($1::uuid[])',[[...filler,newcomer]]);
  await as(owner, async () => assert.equal((await capacity()).registered,4));

  const capMigration = await readFile(new URL('../supabase/migrations/20261226000100_raise_invite_account_capacity.sql', import.meta.url), 'utf8');
  await db.exec(capMigration);
  await db.exec(capMigration); // Safe if apply is retried.
  await as(owner, async () => assert.deepEqual(await capacity(), {limit:1000,registered:4,mayOnboard:true}));
  assert.deepEqual(await hook(newEmail,'google'), {});
  assert.equal((await hook('uninvited@example.invalid','google')).error.http_code,403);
  assert.equal((await hook(newEmail,'email')).error.http_code,403);
  // Keep later tests' original-cap fixture independent of this migration test.
  await db.exec('update supreme_private.account_capacity set account_limit=10 where singleton');
});

test('whole-list deletion is owner-only, cascades only through that list, and preserves existing members’ ability to start a list', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000700_list_deletion.sql', import.meta.url), 'utf8'));
  const disposableOwner=randomUUID(), disposableEditor=randomUUID(), stranger=randomUUID();
  for (const [id,email] of [[disposableOwner,'delete-owner@example.invalid'],[disposableEditor,'delete-editor@example.invalid'],[stranger,'delete-outsider@example.invalid']]) {
    await db.query('insert into auth.users values($1,$2,now())',[id,email]);
  }
  const deleted=(await db.query("insert into public.grocery_lists(name) values('Delete me') returning id")).rows[0].id;
  const untouched=(await db.query("insert into public.grocery_lists(name) values('Keep me') returning id")).rows[0].id;
  await db.query("insert into public.grocery_members(list_id,user_id,role) values($1,$2,'owner'),($1,$3,'editor'),($4,$5,'owner')",[deleted,disposableOwner,disposableEditor,untouched,owner]);
  const destroy=async id=>(await db.query('select public.grocery_delete_list($1) as data',[id])).rows[0].data;
  const mayStart=async ()=>(await db.query('select public.grocery_can_create_list() as data')).rows[0].data;
  const change=async (id,action,name,generation=null,op=randomUUID())=>(await db.query('select public.grocery_apply_for($1,$2,$3,$4,$5) as data',[id,op,action,name,generation])).rows[0].data;
  const generation=randomUUID();
  await as(owner,async()=>{ await change(untouched,'add','Keep'); });
  await as(disposableOwner,async()=>{
    await change(deleted,'add','Current');
    await change(deleted,'add','Bought',null,generation);
    assert.equal((await change(deleted,'buy','Bought',generation)).applied,true);
    assert.ok((await db.query('select public.grocery_create_invite($1,$2) as data',[deleted,'invitee@example.invalid'])).rows[0].data);
    await assert.rejects(()=>destroy(untouched),{code:'42501'});
    await assert.rejects(()=>db.query('delete from public.grocery_lists where id=$1',[deleted]),{code:'42501'});
  });
  await as(disposableEditor,async()=>await assert.rejects(()=>destroy(deleted),{code:'42501'}));
  await as(stranger,async()=>{
    assert.equal(await mayStart(),false);
    await assert.rejects(()=>destroy(deleted),{code:'42501'});
    await assert.rejects(()=>db.query("select public.grocery_create_list('Unauthorized')"),{code:'42501'});
  });
  await as(null,async()=>await assert.rejects(()=>destroy(deleted),{code:'42501'}));
  await as(disposableOwner,async()=>{
    assert.equal(await destroy(deleted),true);
    assert.equal(await mayStart(),true);
    await assert.rejects(()=>destroy(deleted),{code:'42501'});
    assert.equal((await db.query('select public.grocery_snapshot_for($1) as data',[deleted])).rows[0].data,null);
  });
  for (const table of ['public.grocery_members','supreme_private.items','supreme_private.purchases','supreme_private.operation_receipts','supreme_private.list_invites']) {
    assert.equal((await db.query(`select count(*)::int as count from ${table} where list_id=$1`,[deleted])).rows[0].count,0);
  }
  assert.equal((await db.query('select count(*)::int as count from supreme_private.items where list_id=$1',[untouched])).rows[0].count,1);
  await as(disposableEditor,async()=>{
    assert.equal(await mayStart(),true);
    assert.ok((await db.query("select public.grocery_create_list('My new private list') as data")).rows[0].data);
  });
  await as(stranger,async()=>assert.equal(await mayStart(),false));
});

test('direct links are one use, expire, revoke, and never bypass onboarding or capacity', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000800_direct_share_links.sql', import.meta.url),'utf8'));
  const make=(id,create=true)=>scalar('select public.grocery_direct_share_link($1,$2) data',[id,create]);
  const prep=(id,address)=>scalar('select public.grocery_prepare_share_signup($1,$2) data',[id,address]);
  let mine, fromTom, ordinary, tomLink;
  await as(otherMember,async()=>{mine=await create('Share with registered'); ordinary=await make(mine); assert.equal(ordinary.mayOnboard,false);});
  await as(owner,async()=>{fromTom=await create('Share with future member'); tomLink=await make(fromTom); assert.equal(tomLink.mayOnboard,true); assert.deepEqual(await make(fromTom),tomLink);});
  const newcomer='link-new@example.invalid', other='wrong-link@example.invalid';
  await as(null,async()=>{
    await assert.rejects(()=>make(fromTom),{code:'42501'});
    assert.equal(await prep(ordinary.code,newcomer),false);
    assert.equal(await prep(tomLink.code,newcomer),true);
    assert.equal(await prep(tomLink.code,other),false);
  });
  assert.deepEqual(await hook(newcomer,'google'),{});
  assert.equal((await hook(newcomer,'email')).error.http_code,403);
  assert.equal((await hook(other,'google')).error.http_code,403);
  const user=randomUUID();
  await db.query('insert into auth.users values($1,$2,now())',[user,newcomer]);
  await as(outsider,async()=>{ await assert.rejects(()=>accept(tomLink.code),{code:'42501'}); assert.equal(await accept(ordinary.code),mine); });
  await as(user,async()=>{ await assert.rejects(()=>accept(ordinary.code),{code:'42501'}); assert.equal(await accept(tomLink.code),fromTom); assert.equal(await accept(tomLink.code),fromTom); });
  let revoked, expired;
  await as(owner,async()=>{
    assert.equal(await make(fromTom,false),null);
    revoked=await make(fromTom);
    assert.equal(await scalar('select public.grocery_revoke_invite($1,$2) data',[fromTom,revoked.code]),true);
    expired=await make(fromTom);
  });
  await db.query("update supreme_private.list_invites set expires_at=now()-interval '1 second' where code=$1",[expired.code]);
  await as(null,async()=>{ assert.equal(await prep(revoked.code,newcomer),false); assert.equal(await prep(expired.code,newcomer),false); });
  await as(outsider,async()=>{ await assert.rejects(()=>accept(revoked.code),{code:'42501'}); await assert.rejects(()=>accept(expired.code),{code:'42501'}); });
  const constructed=await as(owner,async()=>await make(fromTom));
  const fill=[];
  for(let i=0;i<2;i++) fill.push(randomUUID());
  // Previous fixture users are isolated to the in-memory test DB. Fill every free slot.
  const remaining=10-await scalar('select count(*)::int data from auth.users');
  fill.length=0;
  for(let i=0;i<remaining;i++){const id=randomUUID();fill.push(id);await db.query('insert into auth.users values($1,$2,now())',[id,`link-slot${i}@example.invalid`]);}
  await as(null,async()=>assert.equal(await prep(constructed.code,'full@example.invalid'),false));
  await assert.rejects(()=>db.query('insert into auth.users values($1,$2,now())',[randomUUID(),'full@example.invalid']),{code:'23514'});
  await db.query('delete from auth.users where id=any($1::uuid[])',[fill]);
});

test('agent credential access is per-list, permission-checked, bounded and revocable', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000600_scoped_api_credentials.sql', import.meta.url), 'utf8'));
  let own, other, edit, read, share;
  const mint=(list,label,write,share)=>scalar('select public.supreme_create_api_token($1,$2,$3,$4) data',[list,label,write,share]);
  const revoke=id=>scalar('select public.supreme_revoke_api_token($1) data',[id]);
  const tokens=()=>scalar('select public.supreme_list_api_tokens() data');
  const request=(token,action,list=null,options={})=>scalar('select supreme_gateway.request($1,$2,$3,$4,$5,$6,$7) data',[
    createHash('sha256').update(token).digest(),action,list,options.operation??null,options.name??null,options.generation??null,options.email??null]);
  await as(otherMember,async()=>{ other=await create('Other API list'); await assert.rejects(()=>mint(listId,'editor sharing',false,true),{code:'42501'}); });
  await as(owner,async()=>{
    own=await create('Owner API list');
    await assert.rejects(()=>mint(other,'Not my list',true,true),{code:'42501'});
    edit=await mint(own,'Agent edit',true,false); read=await mint(own,'Agent read',false,false); share=await mint(own,'Agent share',false,true);
    assert.match(edit.token,/^sup_v1_[0-9a-f]{64}$/);
    assert.ok((await tokens()).every(t=>!t.token && !t.secretHash));
    await assert.rejects(()=>request(edit.token,'lists'),{code:'42501'});
  });
  await as(otherMember,async()=>{assert.deepEqual(await tokens(),[]); assert.equal(await revoke(edit.id),false);});
  const gateway=async run=>{try{await db.exec('set role supreme_api_gateway');return await run();}finally{await db.exec('reset role');}};
  let name='Agent apples', generation=randomUUID(), purchase=randomUUID();
  await gateway(async()=>{
    await assert.rejects(()=>db.query('select * from supreme_private.api_credentials'),{code:'42501'});
    await assert.rejects(()=>db.query('select * from public.grocery_lists'),{code:'42501'});
    await assert.rejects(()=>tokens(),{code:'42501'});
    assert.equal((await request('bogus','lists')).status,401);
    assert.deepEqual((await request(edit.token,'lists')).data.lists.map(x=>x.id),[own]);
    for(const action of ['read','add','buy','invite']) assert.equal((await request(edit.token,action,other,{operation:randomUUID(),name,email:'outside@example.invalid'})).status,404);
    assert.equal((await request(read.token,'add',own,{operation:generation,name})).status,403);
    assert.equal((await request(edit.token,'invite',own,{email:emails.get(otherMember)})).status,403);
    assert.equal((await request(share.token,'invite',own,{email:'outside@example.invalid'})).status,403);
    assert.ok((await request(share.token,'invite',own,{email:emails.get(otherMember)})).data.invitationCode);
    assert.equal((await request(edit.token,'add',own,{operation:generation,name})).data.applied,true);
    assert.equal((await request(read.token,'read',own)).data.items[0].name,name);
    const bought=()=>request(edit.token,'buy',own,{operation:purchase,name,generation});
    assert.equal((await bought()).data.applied,true); assert.equal((await bought()).data.applied,true);
    assert.equal((await request(read.token,'read',own)).data.items[0].purchases.length,1);
    assert.equal((await request(edit.token,'add',own,{operation:randomUUID(),name:'bad\nname'})).status,400);
  });
  await as(owner,async()=>assert.equal(await revoke(edit.id),true));
  await db.query("update supreme_private.api_credentials set expires_at=now()-interval '1 second' where id=$1",[share.id]);
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001000_perpetual_agent_access.sql',import.meta.url),'utf8'));
  const dates=await db.query('select id, expires_at::text, isfinite(expires_at) as finite from supreme_private.api_credentials');
  assert.deepEqual(dates.rows.filter(x=>!x.finite).map(x=>x.id),[read.id]);
  const next=await as(owner,()=>mint(own,'New agent access',false,false));
  assert.equal(next.expiresAt,'infinity');
  assert.equal((await as(owner,tokens)).every(x=>x.expiresAt==='infinity'),true);
  await gateway(async()=>{
    assert.equal((await request(edit.token,'read',own)).status,401);
    assert.equal((await request(share.token,'read',own)).status,401);
    let last; for(let i=0;i<61;i++)last=await request(read.token,'read',own);
    assert.equal(last.status,429);
  });
});

test('app-only invitations bind to Google, consume once and grant list creation without sharing a list', async () => {
  await db.exec("alter table auth.users add column raw_app_meta_data jsonb not null default '{}'::jsonb");
  await db.exec(await readFile(new URL('../supabase/migrations/20261224000900_app_invitations.sql',import.meta.url),'utf8'));
  const role = await as(owner, () => scalar('select public.supreme_can_invite_users() data'));
  assert.equal(role,true);
  await as(otherMember,()=>assert.rejects(()=>scalar('select public.supreme_create_app_invitation() data'),{code:'42501'}));
  await as(null,()=>assert.rejects(()=>scalar('select public.supreme_create_app_invitation() data'),{code:'42501'}));
  const {code, expiresAt}=await as(owner,()=>scalar('select public.supreme_create_app_invitation() data'));
  assert.ok(Date.parse(expiresAt)-Date.now()>6.99*86400_000);
  const status = () => as(null,()=>scalar('select public.supreme_invite_signup_available($1,true) data',[code]));
  const prepare = email => as(null,()=>scalar('select public.supreme_prepare_app_signup($1,$2) data',[code,email]));
  const email='app-invite-fixture@example.invalid', newUser=randomUUID();
  assert.equal(await status(),true);
  assert.ok((await hook(email,'google')).error);
  assert.equal(await prepare(email),true);
  assert.equal(await prepare('other@example.invalid'),false);
  assert.ok((await hook(email,'email')).error);
  assert.deepEqual(await hook(email,'google'),{});
  await db.query("insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values ($1,$2,now(),$3)",[newUser,email,{provider:'google'}]);
  assert.equal(await status(),false);
  assert.equal(await prepare(email),false);
  assert.ok((await hook(email,'google')).error);
  await as(newUser, async()=>{
    assert.deepEqual(await scalar('select public.grocery_list_directory() data'),[]);
    assert.equal(await scalar('select public.grocery_can_create_list() data'),true);
    assert.equal(await scalar('select public.supreme_can_invite_users() data'),false);
  });
  await db.query('delete from auth.users where id=$1',[newUser]);
  assert.equal(await status(),false);
});

test('new item scopes preserve old keys and execute ordered bulk through shared UI writes',async()=>{
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001100_agent_item_operations.sql',import.meta.url),'utf8'));
  const list=await as(owner,()=>create('Batch owner list'));
  const ms=await as(otherMember,()=>create('Separate batch list'));
  const fixture=(kind,name,opts={})=>({kind,name,operationId:randomUUID(),...opts});
  const mint=(write,manage,purge)=>as(owner,()=>scalar('select public.supreme_create_scoped_api_token($1,$2,$3,false,$4,$5) data',[list,'Batch check',write,manage,purge]));
  const old=await as(owner,()=>scalar('select public.supreme_create_api_token($1,$2,true,false) data',[list,'Old scope']));
  const extended=await mint(true,true,false), deletion=await mint(false,false,true);
  const makeHash=token=>createHash('sha256').update(token).digest();
  const batch=async (token,ops,target=list)=>{
    try{await db.exec('set role supreme_api_gateway');return await scalar('select supreme_gateway.request_items($1,$2,$3::jsonb) data',[makeHash(token),target,JSON.stringify(ops)]);}
    finally{await db.exec('reset role');}
  };
  await as(null,async()=>assert.rejects(()=>scalar('select public.supreme_create_scoped_api_token($1,$2,true,false,true,true) data',[list,'Denied']),{code:'42501'}));
  await as(owner,async()=>assert.rejects(()=>scalar('select supreme_gateway.request_items($1,$2,$3::jsonb) data',[makeHash(old.token),list,'[]']),{code:'42501'}));
  const resetRate=()=>db.query('delete from supreme_private.api_owner_rate where user_id=$1',[owner]);
  await resetRate();
  const first=fixture('add','First'), second=fixture('add','Second');
  assert.equal((await batch(old.token,[first],ms)).status,404);
  assert.equal((await batch(old.token,[first,fixture('remove','First',{generation:first.operationId})])).status,403);
  assert.deepEqual(await as(owner,()=>scalar('select public.grocery_snapshot_for($1) data',[list])),{id:list,revision:0,items:[]});
  const edit=fixture('edit','First',{generation:first.operationId,newName:'Renamed',quantity:0.225,unit:'kg',note:'Loose'});
  const move=fixture('move','Second',{generation:second.operationId,before:'Renamed',beforeGeneration:edit.operationId});
  const remove=fixture('remove','Renamed',{generation:edit.operationId});
  const undo=fixture('undo','Renamed',{generation:remove.operationId});
  const stale=fixture('buy','Renamed',{generation:remove.operationId});
  const buy=fixture('buy','Renamed',{generation:undo.operationId});
  const editHistory=fixture('edit_history','Renamed',{generation:buy.operationId,quantity:2,unit:'each',note:''});
  const operations=[first,second,edit,move,remove,undo,stale,buy,editHistory];
  const expected=operations.map(x=>({operationId:x.operationId,applied:x!==stale}));
  const applied=await batch(extended.token,operations); assert.equal(applied.status,200);assert.deepEqual(applied.data,{results:expected,revision:8});
  assert.deepEqual((await batch(extended.token,operations)).data,applied.data);
  const view=await as(owner,()=>scalar('select public.grocery_snapshot_for($1) data',[list]));
  const item=view.items.find(x=>x.name==='Renamed');
  assert.equal(item.active,false);assert.equal(item.quantity,2);assert.equal(item.purchases[0].note,'Loose');assert.equal(item.purchases[0].quantity,0.225);
  const purge=fixture('delete_history','Renamed',{generation:buy.operationId});
  assert.equal((await batch(extended.token,[purge])).status,403);
  assert.equal((await batch(deletion.token,[fixture('delete','Second',{generation:second.operationId})])).status,400);
  assert.equal((await batch(deletion.token,[purge])).data.results[0].applied,true);
  assert.equal((await batch(old.token,[fixture('add','Allowed via original scope')])).status,200);
  assert.equal((await batch(extended.token,[first,first])).status,400);
  assert.equal((await batch(extended.token,[fixture('move','Second',{generation:second.operationId,before:'Other'})])).status,400);
  await resetRate();
  await db.query('insert into supreme_private.api_owner_rate (user_id,minute,used) values ($1,date_trunc(\'minute\',now()),59)',[owner]);
  const deniedA=fixture('add','Throttle A'), deniedB=fixture('add','Throttle B');
  assert.equal((await batch(extended.token,[deniedA,deniedB])).status,429);
  assert.equal((await batch(extended.token,[deniedA])).status,200);
  assert.equal((await batch(old.token,[deniedB])).status,429);
  await resetRate();
  // Hit the 500-item cap halfway through a batch; earlier item and receipt roll back.
  let initial=(await db.query('select count(*)::int as n from supreme_private.items where list_id=$1',[list])).rows[0].n;
  await db.query(`insert into supreme_private.items(list_id,name,active,removed,generation,quantity,note,unit,active_rank)
    select $1,'Cap fixture '||g,true,false,gen_random_uuid(),1,'','each',-g from generate_series(1,$2::int) g`,[list,499-initial]);
  const capA=fixture('add','Cap A'), capB=fixture('add','Cap B');
  assert.equal((await batch(extended.token,[capA,capB])).status,409);
  assert.equal((await db.query('select count(*)::int as n from supreme_private.items where list_id=$1',[list])).rows[0].n,499);
  assert.equal((await batch(extended.token,[capA])).data.results[0].applied,true);
  await as(owner,()=>scalar('select public.supreme_revoke_api_token($1) data',[extended.id]));
  assert.equal((await batch(extended.token,[first])).status,401);
});

test('agent setup grants once, inherits only existing scopes, and revokes as a connection',async()=>{
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001200_agent_setup_links.sql',import.meta.url),'utf8'));
  const list=await as(otherMember,()=>create('Agent setup list'));
  const other=await as(owner,()=>create('Never accessible'));
  const issue=id=>scalar('select public.supreme_issue_agent_setup($1) data',[id]);
  const connect=()=>scalar('select public.supreme_create_agent_connection($1,$2,true,false,false,false) data',[list,'Setup UI']);
  const gateway=async run=>{try{await db.exec('set role supreme_api_gateway');return await run();}finally{await db.exec('reset role');}};
  const hash=value=>createHash('sha256').update(value).digest();
  const redeem=code=>scalar('select supreme_gateway.redeem_agent_setup($1) data',[hash(code)]);
  const call=(key,list,action='read',name=null)=>scalar('select supreme_gateway.request($1,$2,$3,$4,$5,null,null) data',[hash(key),action,list,randomUUID(),name]);
  const guarded={status:401,error:'invalid_setup'};
  await as(null,()=>assert.rejects(connect,{code:'42501'}));
  await as(owner,()=>assert.rejects(connect,{code:'42501'}));
  const old=await as(otherMember,()=>scalar('select public.supreme_create_api_token($1,$2,true,false) data',[list,'Existing key']));
  const root=await as(otherMember,connect);
  assert.equal(Object.hasOwn(root,'token'),false);
  assert.match(root.code,/^sup_setup_[0-9a-f]{64}$/);
  await as(owner,()=>assert.rejects(()=>issue(root.id),{code:'42501'}));
  await as(otherMember,()=>assert.rejects(()=>redeem(root.code),{code:'42501'}));
  const fresh=await as(otherMember,()=>issue(root.id));
  assert.notEqual(root.code,fresh.code);
  let agent;
  await gateway(async()=>{
    await assert.rejects(()=>issue(root.id),{code:'42501'});
    await assert.rejects(()=>db.query('select * from supreme_private.api_setup_links'),{code:'42501'});
    assert.deepEqual(await redeem('bad'),guarded);
    assert.deepEqual(await redeem(root.code),guarded);
    agent=(await redeem(fresh.code)).data;
    assert.ok(agent);assert.match(agent.accessToken,/^sup_v1_[0-9a-f]{64}$/);
    assert.equal(agent.listId,list);assert.equal(agent.tokenType,'Bearer');
    assert.deepEqual(await redeem(fresh.code),guarded);
    assert.equal((await call(agent.accessToken,list,'add','Fixture bread')).status,200);
    assert.equal((await call(agent.accessToken,other)).status,404);
    assert.equal((await call(old.token,list)).status,200);
    assert.equal((await scalar('select supreme_gateway.request_items($1,$2,$3::jsonb) data',[hash(agent.accessToken),list,
      JSON.stringify([{kind:'remove',name:'Fixture bread',operationId:randomUUID(),generation:randomUUID()}])])).status,403);
  });
  const second=await as(otherMember,()=>issue(root.id));
  await db.query("update supreme_private.api_setup_links set expires_at=clock_timestamp()-interval '1 second' where connection_id=$1",[root.id]);
  assert.deepEqual(await gateway(()=>redeem(second.code)),guarded);
  const pending=await as(otherMember,()=>issue(root.id));
  const listed=await as(otherMember,()=>scalar('select public.supreme_list_api_tokens() data'));
  assert.deepEqual(new Set(listed.map(x=>x.id)),new Set([root.id,old.id]));
  assert.ok(listed.every(x=>!x.code&&!x.token&&!x.accessToken));
  await as(otherMember,()=>scalar('select public.supreme_revoke_api_token($1) data',[root.id]));
  await gateway(async()=>{
    assert.deepEqual(await redeem(pending.code),guarded);
    assert.equal((await call(agent.accessToken,list)).status,401);
    assert.equal((await call(old.token,list)).status,200);
  });
  const replacementLink=await as(otherMember,()=>issue(old.id));
  const oldChild=(await gateway(()=>redeem(replacementLink.code))).data.accessToken;
  assert.equal((await gateway(()=>call(oldChild,list))).status,200);
  const membershipPending=await as(otherMember,()=>issue(old.id));
  await db.query('delete from public.grocery_members where user_id=$1 and list_id=$2',[otherMember,list]);
  await gateway(async()=>{
    assert.deepEqual(await redeem(membershipPending.code),guarded);
    assert.equal((await call(oldChild,list)).status,404);
  });
});

test('export import previews, combines final states, safely resumes, and has a separate budget',async()=>{
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001300_agent_import.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261224001700_import_to_buy_at_top.sql',import.meta.url),'utf8'));
  const importer=randomUUID(),importOther=randomUUID();
  await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now()),($3,$4,now())',[importer,'fresh-import@example.invalid',importOther,'fresh-import-other@example.invalid']);
  const list=randomUUID(),other=randomUUID();
  await db.query("insert into public.grocery_lists(id,name) values($1,'Import fixture'),($2,'Other import fixture')",[list,other]);
  await db.query("insert into public.grocery_members(list_id,user_id,role) values($1,$2,'owner'),($3,$4,'owner')",[list,importer,other,importOther]);
  const gateway=async run=>{try{await db.exec('set role supreme_api_gateway');return await run();}finally{await db.exec('reset role');}};
  const key=(label,write)=>as(importer,()=>scalar('select public.supreme_create_api_token($1,$2,$3,false) data',[list,label,write]));
  const w=await key('Import write test',true), r=await key('Import read test',false);
  const h=k=>createHash('sha256').update(k.token).digest();
  const imp=(key,l,b,d,items)=>gateway(()=>scalar('select supreme_gateway.import_items($1,$2,$3,$4,$5::jsonb) data',[h(key),l,b,d,JSON.stringify(items)]));
  const snap=()=>as(importer,()=>scalar('select public.grocery_snapshot_for($1) data',[list]));
  const b=randomUUID();
  const valid=[{name:'Apples',status:'bought'},{name:'Green Tea',status:'to_buy'},{name:'green  tea',status:'bought'},{name:'Milk',status:'to_buy'}];
  const malformed=[{name:'a',status:'bought',quantity:1}];
  const normal=(action,name)=>gateway(()=>scalar('select supreme_gateway.request($1,$2,$3,$4,$5,null,null) data',[h(w),action,list,randomUUID(),name]));
  assert.equal((await normal('add','milk')).status,200);
  await db.query('delete from supreme_private.api_owner_rate where user_id=$1',[importer]);
  await db.query('insert into supreme_private.api_owner_rate(user_id,minute,used) values($1,date_trunc(\'minute\',now()),60)',[importer]);
  assert.equal((await normal('add','ordinary rate still limited')).status,429);
  const before=await snap();
  assert.equal((await imp(r,list,b,true,valid)).status,403);
  assert.equal((await imp(w,other,b,true,valid)).status,404);
  assert.equal((await imp(w,list,b,true,malformed)).status,400);
  await as(importer,()=>assert.rejects(scalar('select supreme_gateway.import_items($1,$2,$3,true,$4::jsonb) data',[h(w),list,b,JSON.stringify(valid)]),{code:'42501'}));
  await gateway(()=>assert.rejects(db.query('select result from supreme_private.api_import_receipts'),{code:'42501'}));
  const preview=(await imp(w,list,b,true,valid));assert.equal(preview.status,200);
  assert.deepEqual([preview.data.wouldInsert,preview.data.existing,preview.data.duplicates,preview.data.replayed],[2,1,1,false]);
  assert.deepEqual(preview.data.items,[{index:0,name:'Apples',status:'bought',existing:false},{index:1,name:'Green Tea',status:'both',existing:false},{index:3,name:'Milk',status:'to_buy',existing:true}]);
  assert.deepEqual(await snap(),before);
  const committed=(await imp(w,list,b,false,valid));assert.equal(committed.status,200);
  assert.equal(committed.data.inserted,2);assert.equal(committed.data.revision,before.revision+2);
  const saved=await snap();const find=n=>saved.items.find(item=>item.name===n);
  assert.equal(find('Apples').active,false);assert.equal(find('Apples').purchases.length,1);
  assert.equal(find('Green Tea').active,true);assert.equal(find('Green Tea').purchases.length,1);
  assert.deepEqual(find('milk'),before.items[0]);
  assert.deepEqual(order(saved),['Green Tea','milk']);
  const replay=await imp(w,list,b,false,valid);assert.deepEqual(replay.data,{...committed.data,replayed:true});
  assert.deepEqual(await snap(),saved);
  assert.equal((await imp(w,list,b,false,valid.slice(1))).error,'batch_conflict');
  const next=(await imp(w,list,randomUUID(),false,[{name:'APPLES',status:'to_buy'}]));
  assert.equal(next.data.existing,1);assert.deepEqual(await snap(),saved);
  const lot=Array.from({length:80},(_,i)=>({name:`Import demo ${i}`,status:'bought'}));
  assert.equal((await imp(w,list,randomUUID(),true,lot)).status,200);
  assert.equal((await imp(w,list,randomUUID(),true,lot)).status,200);
  assert.equal((await imp(w,list,randomUUID(),true,lot)).status,429);
  assert.deepEqual(await snap(),saved);
  await db.query('delete from supreme_private.api_import_rate where user_id=$1',[importer]);
  await db.query(`insert into supreme_private.items(list_id,name,active,removed,generation,quantity,note,unit,active_rank,last_bought)
    select $1,'Fixture cap '||i,false,true,gen_random_uuid(),1,'','each',-i-1000,null from generate_series(1,496) i`,[list]);
  const cap=await imp(w,list,randomUUID(),false,[{name:'Fit only alone',status:'to_buy'},{name:'Too many',status:'bought'}]);
  assert.equal(cap.error,'item_limit');assert.equal((await snap()).items.length,499);
  await as(importer,()=>scalar('select public.supreme_revoke_api_token($1) data',[w.id]));
  assert.equal((await imp(w,list,b,false,valid)).status,401);
});

test('confirmed replacement is atomic, guarded by both generations, and idempotent', async () => {
  const source = 'Synthetic rename source', target = 'Synthetic bought target';
  const sourceId = randomUUID(), targetId = randomUUID(), buyId = randomUUID(), replaceId = randomUUID();
  const replace = async (kind = 'edit', generation = sourceId, bought = buyId, qty = 3, id = replaceId) => (await db.query(
    'select public.grocery_replace_bought_for($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as data',
    [listId, id, kind, source, generation, qty, 'new note', target, 'each', bought],
  )).rows[0].data;
  await as(owner, async () => {
    await apply('add', source, { id: sourceId });
    await apply('add', target, { id: targetId });
    await apply('buy', target, { generation: targetId, id: buyId });
    const before = await snapshot();
    assert.equal((await apply('edit', source, { generation: sourceId, newName: target, quantity: 3, note: '' })).applied, false);
    assert.equal((await replace('edit', randomUUID())).applied, false);
    assert.equal((await replace('edit', sourceId, randomUUID())).applied, false);
    await assert.rejects(() => replace('edit', sourceId, buyId, 0), { code: '22023' });
    assert.deepEqual(await snapshot(), before);
  });
  await as(outsider, async () => await assert.rejects(() => replace(), { code: '42501' }));
  await as(null, async () => await assert.rejects(() => replace(), { code: '42501' }));
  await as(otherMember, async () => {
    const before = await snapshot();
    const result = await replace();
    assert.equal(result.applied, true);
    assert.equal(result.snapshot.revision, before.revision + 1);
    assert.equal(result.snapshot.items.some(i => i.name === source), false);
    const after = result.snapshot.items.find(i => i.name === target);
    assert.equal(after.active, true);
    assert.equal(after.quantity, 3);
    assert.equal(after.note, 'new note');
    assert.equal(after.rank, before.items.find(i => i.name === source).rank);
    assert.deepEqual(after.purchases, []);
    assert.deepEqual(await replace(), result);
  });
});

test('bought stays chronological; restoring keeps the parked slot after new items and visible moves', async () => {
  const list = await as(owner, () => create('Synthetic parked order'));
  const write = (kind, name, options) => writeFor(list,kind,name,options);
  const bought = snap => snap.items.filter(row => !row.active && row.lastBought != null)
    .sort((a,b) => b.lastBought-a.lastBought).map(row => row.name);
  const moveBought = (name,gen,before,anchor) => scalar('select public.grocery_move_bought_for($1,$2,$3,$4,$5,$6) data',
    [list,randomUUID(),name,gen,before,anchor]);
  await as(owner, async () => {
    const ids = Object.fromEntries(['Dates','Cheese','Bread','Apples'].map(name=>[name,randomUUID()]));
    for (const name of Object.keys(ids)) await write('add',name,{id:ids[name]});
    assert.deepEqual(order(await snapFor(list)),['Apples','Bread','Cheese','Dates']);
    const breadBought = randomUUID(), cheeseBought = randomUUID();
    await write('buy','Bread',{id:breadBought,generation:ids.Bread});
    await write('buy','Cheese',{id:cheeseBought,generation:ids.Cheese});
    const recent = await snapFor(list);
    assert.deepEqual(bought(recent),['Cheese','Bread']);
    assert.equal((await moveBought('Bread',breadBought,'Cheese',cheeseBought)).applied,false);
    assert.deepEqual(await snapFor(list),recent);
    await write('add','Eggs');
    await write('move','Dates',{generation:ids.Dates,before:'Apples',beforeGeneration:ids.Apples});
    const restoredCheese = await write('add','Cheese',{generation:cheeseBought});
    assert.deepEqual(order(restoredCheese.snapshot),['Eggs','Dates','Apples','Cheese']);
    const restoredBread = await write('add','Bread',{generation:breadBought});
    assert.deepEqual(order(restoredBread.snapshot),['Eggs','Dates','Apples','Bread','Cheese']);
    assert.equal(restoredBread.snapshot.items.find(item=>item.name==='Bread')?.purchases.length,1);
    assert.equal((await write('buy','Bread',{generation:ids.Bread})).applied,false);
  });
  await as(outsider, () => assert.rejects(() => moveBought('Bread',randomUUID(),null,null), {code:'42501'}));
  await as(null, () => assert.rejects(() => moveBought('Bread',randomUUID(),null,null), {code:'42501'}));
});

test('personal category overrides stay private across accounts and reset cleanly', async () => {
  const read = () => scalar('select public.grocery_my_categories() data');
  const set = (name,category) => scalar('select public.grocery_set_my_category($1,$1,$2) data', [name,category]);
  await as(owner, async () => {
    await set('טחינה','snacks');
    await set('שם חדש','produce');
    assert.equal((await read()).length,2);
    await assert.rejects(() => set('טחינה','not-allowed'), {code:'23514'});
    await assert.rejects(() => db.query('insert into public.grocery_category_overrides values ($1,$2,$2,$3)',[otherMember,'foreign','pantry']),{code:'42501'});
  });
  await as(otherMember, async () => {
    assert.deepEqual(await read(),[]);
    await set('טחינה','drinks');
    assert.equal((await db.query('select count(*)::int as n from public.grocery_category_overrides')).rows[0].n,1);
    assert.equal((await read())[0].category,'drinks');
  });
  await as(owner, async () => {
    assert.equal((await read()).find(row=>row.key==='טחינה').category,'snacks');
    await set('טחינה',null);
    assert.equal((await read()).find(row=>row.key==='טחינה'),undefined);
  });
  await as(otherMember, async () => assert.equal((await read())[0].category,'drinks'));
  await as(null, async () => { await assert.rejects(read,{code:'42501'}); await assert.rejects(() => set('טחינה','produce'),{code:'42501'}); });
});

test('category slot moves are atomic, preserve unrelated and parked positions, and reject stale or unauthorized moves', async () => {
  const list = await as(owner,()=>create('Synthetic category slot list'));
  const call = (id,before,cohort) => scalar('select public.grocery_move_slots_for($1,$2,$3,$4,$5::jsonb) data',[list,id,'Rice',before,JSON.stringify(cohort)]);
  await as(owner,async()=>{
    const ids = Object.fromEntries(['Rice','Carrot','Pasta','Milk','Tahini'].map(name=>[name,randomUUID()]));
    for(const [name,id] of Object.entries(ids)) await writeFor(list,'add',name,{id});
    await writeFor(list,'buy','Milk',{generation:ids.Milk});
    const cohort=['Tahini','Pasta','Rice'].map(name=>({name,generation:ids[name]}));
    const id=randomUUID();
    const moved=await call(id,'Tahini',cohort);
    assert.equal(moved.applied,true);
    assert.deepEqual(order(moved.snapshot),['Rice','Tahini','Carrot','Pasta']);
    assert.deepEqual(await call(id,'Tahini',cohort),moved);
    const stale=await call(randomUUID(),'Tahini',cohort);
    assert.equal(stale.applied,false);
    assert.equal(stale.snapshot.revision,moved.snapshot.revision);
    const generation=moved.snapshot.items.find(row=>row.name==='Milk').generation;
    const restored=await writeFor(list,'add','Milk',{generation});
    assert.deepEqual(order(restored.snapshot),['Rice','Milk','Tahini','Carrot','Pasta']);
  });
  await as(outsider,()=>assert.rejects(()=>call(randomUUID(),null,[]),{code:'42501'}));
  await as(null,()=>assert.rejects(()=>call(randomUUID(),null,[]),{code:'42501'}));
});

test('guarded item patches merge separate fields, reject conflicting fields atomically and replay immutable receipts', async () => {
  const list = await as(owner, () => create('Guarded synthetic list'));
  const code = await as(owner, () => invite(list, emails.get(otherMember)));
  await as(otherMember, () => accept(code));
  const name = 'Synthetic apples';
  const seeded = await as(owner, () => writeFor(list, 'add', name));
  const generation = seeded.snapshot.items[0].generation;
  function patch(user, changes, options = {}) {
    return as(user, () => scalar('select public.grocery_patch_item_for($1,$2,$3,$4,$5,$6::jsonb,$7) data',
      [list, options.id ?? randomUUID(), options.kind ?? 'edit', options.name ?? name, options.generation ?? generation, changes, options.bought ?? null]));
  }
  const note = (before, after) => ({ note: { before, after } });
  const measure = (quantity, unit = 'each') => ({ quantity, unit });
  const quantity = (before, after) => ({ measure: { before, after } });
  await assert.rejects(() => patch(outsider, note('', 'not applied')), { code: '42501' });
  await assert.rejects(() => patch(null, note('', 'not applied')), { code: '42501' });
  await assert.rejects(() => patch(owner, { note: { before: null, after: 'invalid' } }), { code: '22023' });
  await assert.rejects(() => patch(owner, quantity(measure(1), measure(3.5))), { code: '22023' });
  assert.equal((await patch(owner, note('', 'From shopper A'))).applied, true);
  const merged = await patch(otherMember, quantity(measure(1), measure(2.5, 'kg')));
  assert.equal(merged.applied, true);
  assert.deepEqual(merged.snapshot.items.map(({ quantity, unit, note }) => ({ quantity, unit, note })),
    [{ quantity: 2.5, unit: 'kg', note: 'From shopper A' }]);
  const id = randomUUID();
  const conflicting = { ...note('', 'Stale draft'), ...quantity(measure(2.5, 'kg'), measure(3)) };
  const blocked = await patch(otherMember, conflicting, { id });
  assert.equal(blocked.applied, false);
  assert.deepEqual(blocked.snapshot, merged.snapshot);
  const cleared = await patch(owner, note('From shopper A', ''));
  const replay = await patch(otherMember, conflicting, { id });
  assert.equal(replay.applied, false);
  assert.deepEqual(replay.snapshot, cleared.snapshot);
  const successId = randomUUID();
  const first = await patch(otherMember, note('', 'Saved once'), { id: successId });
  const repeat = await patch(otherMember, note('', 'Saved once'), { id: successId });
  assert.equal(repeat.applied, true);
  assert.deepEqual(repeat.snapshot, first.snapshot);
  const bought = await as(owner, () => writeFor(list, 'buy', name, { generation }));
  assert.equal((await patch(owner, note('Saved once', 'Stale active edit'))).applied, false);
  const renamed = await patch(owner, { name: 'Synthetic pears' }, { kind: 'edit_history', generation: bought.snapshot.items[0].generation });
  assert.equal(renamed.applied, true);
  assert.equal(renamed.snapshot.items[0].name, 'Synthetic pears');
  assert.equal(renamed.snapshot.items[0].note, 'Saved once');
  const fresh = await as(owner, () => writeFor(list, 'add', 'Synthetic peaches'));
  const source = fresh.snapshot.items.find(item => item.name === 'Synthetic peaches');
  const target = fresh.snapshot.items.find(item => item.name === 'Synthetic pears');
  const replacement = { name: target.name, boughtBefore: { quantity: target.quantity, unit: target.unit, note: target.note } };
  const options = { name: source.name, generation: source.generation, bought: target.generation };
  await patch(otherMember, note('Saved once', 'Updated after confirmation'), { kind: 'edit_history', name: target.name, generation: target.generation });
  const staleReplacement = await patch(owner, replacement, options);
  assert.equal(staleReplacement.applied, false);
  assert.equal(staleReplacement.snapshot.items.length, 2);
  const confirmed = await patch(owner, { ...replacement, boughtBefore: { ...replacement.boughtBefore, note: 'Updated after confirmation' } }, options);
  assert.equal(confirmed.applied, true);
  assert.equal(confirmed.snapshot.items.length, 1);
});

test('invitation binding is available only through the restricted server gateway after rollout', async () => {
  for (const migration of ['20261224002100_verified_invite_gateway.sql', '20261224002200_close_anonymous_invite_binding.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  await as(null, async () => {
    const permissions = await scalar(`select not has_function_privilege('anon','public.grocery_prepare_share_signup(uuid,text)','EXECUTE')
      and not has_function_privilege('anon','public.supreme_prepare_app_signup(uuid,text)','EXECUTE') data`);
    assert.equal(permissions, true);
  });
  assert.equal(await scalar(`select not has_function_privilege('authenticated','supreme_gateway.bind_verified_google_invite(text,uuid,text)','EXECUTE')
    and not has_schema_privilege('anon','supreme_gateway','USAGE')
    and not has_table_privilege('supreme_api_gateway','supreme_private.app_invites','UPDATE')
    and not has_table_privilege('supreme_api_gateway','supreme_private.list_invites','SELECT') data`), true);
  await db.exec('update supreme_private.account_capacity set account_limit=registered+2 where singleton');
  const list = await as(owner, () => create('Verified gateway fixture'));
  const share = await as(owner, () => scalar('select public.grocery_direct_share_link($1,true) data',[list]));
  const app = await as(owner, () => scalar('select public.supreme_create_app_invitation() data'));
  const appEmail = 'gateway-app@example.invalid', listEmail = 'gateway-list@example.invalid';
  async function bind(kind, code, email) {
    try {
      await db.exec('set role supreme_api_gateway');
      return await scalar('select supreme_gateway.bind_verified_google_invite($1,$2,$3) data',[kind,code,email]);
    } finally { await db.exec('reset role'); }
  }
  assert.equal(await bind('app', app.code, appEmail), true);
  assert.equal(await bind('list', share.code, listEmail), true);
  assert.equal(await bind('app', randomUUID(), appEmail), false);
  assert.deepEqual(await hook(appEmail,'google'), {});
  assert.deepEqual(await hook(listEmail,'google'), {});
});

test('revision-aware list sync avoids unchanged snapshots without weakening membership checks', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261226000200_revision_aware_sync.sql', import.meta.url), 'utf8'));
  const isolated = await as(owner, () => create('Conditional sync isolation'));
  const sync = (id, revision = null, ids = null) => scalar('select public.grocery_sync_for($1,$2,$3::uuid[]) data', [id,revision,ids]);
  await as(null, async () => await assert.rejects(() => sync(isolated), { code: '42501' }));
  await as(outsider, async () => assert.equal(await sync(isolated, 0, []), null));
  await as(owner, async () => {
    const start = await sync(isolated);
    assert.deepEqual(start, { snapshot: await snapFor(isolated) });
    const ids = (await db.query('select list_id from public.grocery_members order by list_id')).rows.map(r=>r.list_id);
    assert.deepEqual(await sync(isolated, start.snapshot.revision, ids), { revision: 0 });
    assert.deepEqual(await sync(isolated, 0, []), { revision: 0, directoryChanged: true });
    await writeFor(isolated,'add','Conditional milk');
    assert.deepEqual(await sync(isolated, 0), { snapshot: await snapFor(isolated) });
  });
  await db.query("insert into public.grocery_members(list_id,user_id,role) values ($1,$2,'editor')", [isolated,otherMember]);
  await as(otherMember, async () => assert.deepEqual(await sync(isolated, 1), { revision: 1 }));
  await db.query('delete from public.grocery_members where list_id=$1 and user_id=$2', [isolated,otherMember]);
  await as(otherMember, async () => {
    assert.equal(await sync(isolated, 1, [isolated,listId].sort()), null);
    const remaining = await snapFor(listId);
    assert.deepEqual(await sync(listId, remaining.revision, [isolated,listId].sort()), { revision: remaining.revision, directoryChanged: true });
  });
});

test('human roles enforce sharing, export, list management and all item write gates', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261226000300_human_list_roles.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261226000400_agent_list_roles.sql', import.meta.url), 'utf8'));
  const list = await as(owner, () => create('Synthetic roles'));
  const link = role => scalar('select public.grocery_direct_share_link_for_role($1,true,$2) data',[list,role]);
  const join = code => scalar('select public.grocery_accept_invite($1) data',[code]);
  const mayExport=()=>scalar('select public.grocery_can_export($1) data',[list]);
  const rename=()=>scalar('select public.grocery_rename_list($1,$2) data',[list,'Synthetic renamed']);
  const del=()=>scalar('select public.grocery_delete_list($1) data',[list]);
  const editorLink=await as(owner,()=>link('editor'));
  assert.equal(editorLink.role,'editor');
  assert.equal(await as(otherMember,()=>join(editorLink.code)),list);
  await as(otherMember,async()=>{
    assert.equal(await mayExport(),true);
    await assert.rejects(rename,{code:'42501'});
    await assert.rejects(del,{code:'42501'});
    await assert.rejects(()=>link('owner'),{code:'22023'});
    assert.equal((await writeFor(list,'add','Synthetic apples')).applied,true);
  });
  const readerLink=await as(otherMember,()=>link('reader'));
  assert.equal(readerLink.role,'reader');
  assert.notEqual(readerLink.code,editorLink.code);
  assert.equal(await as(otherMember,()=>link('reader')).then(x=>x.code),readerLink.code);
  assert.equal(await as(outsider,()=>join(readerLink.code)),list);
  await as(outsider,async()=>{
    assert.equal((await scalar('select public.grocery_list_directory() data')).find(x=>x.id===list).role,'reader');
    const before=await snapFor(list);
    assert.equal(before.items[0].name,'Synthetic apples');
    assert.equal(await mayExport(),false);
    await assert.rejects(()=>link('reader'),{code:'42501'});
    await assert.rejects(rename,{code:'42501'});
    await assert.rejects(del,{code:'42501'});
    await assert.rejects(()=>scalar('select public.grocery_create_invite($1,$2) data',[list,emails.get(owner)]),{code:'42501'});
    await assert.rejects(()=>scalar('select public.grocery_revoke_invite($1,$2) data',[list,readerLink.code]),{code:'42501'});
    for (const kind of ['add','buy','remove','undo','delete_history']) await assert.rejects(()=>writeFor(list,kind,'Synthetic apples',{generation:before.items[0].generation}),{code:'42501'});
    await assert.rejects(()=>scalar('select public.grocery_patch_item_for($1,$2,$3,$4,$5,$6::jsonb) data',[list,randomUUID(),'edit','Synthetic apples',before.items[0].generation,JSON.stringify({note:{before:'',after:'Disallowed'}})]),{code:'42501'});
    await assert.rejects(()=>scalar('select public.grocery_move_slots_for($1,$2,$3,null,$4::jsonb) data',[list,randomUUID(),'Synthetic apples','[]']),{code:'42501'});
    await assert.rejects(()=>scalar('select public.grocery_move_bought_for($1,$2,$3,$4,null,null) data',[list,randomUUID(),'Synthetic apples',before.items[0].generation]),{code:'42501'});
    assert.deepEqual(await snapFor(list),before);
  });
  const readForEditor=await as(owner,()=>link('reader'));
  await as(otherMember,()=>join(readForEditor.code));
  assert.equal(await as(otherMember,mayExport),true);
  await as(owner,async()=>{
    assert.equal(await mayExport(),true);
    assert.equal(await rename(),'Synthetic renamed');
    assert.equal((await scalar('select public.grocery_list_directory() data')).find(x=>x.id===list).name,'Synthetic renamed');
    assert.equal(await del(),true);
  });
  await as(null,async()=>await assert.rejects(mayExport,{code:'42501'}));
});

test('agent notes: create with a note and change the note without restating quantity', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261228000100_agent_note_edits.sql', import.meta.url), 'utf8'));
  await db.exec('delete from supreme_private.api_credentials; delete from supreme_private.api_owner_rate');
  const list = await as(owner, () => create('Synthetic notes'));
  const minted = await as(owner, () => scalar('select public.supreme_create_scoped_api_token($1,$2,true,true,true,false) data',[list,'Notes check']));
  const digest = createHash('sha256').update(minted.token).digest();
  const batch = async (ops) => {
    try { await db.exec('set role supreme_api_gateway'); return await scalar('select supreme_gateway.request_items($1,$2,$3::jsonb) data',[digest,list,JSON.stringify(ops)]); }
    finally { await db.exec('reset role'); }
  };
  const item = async (name) => (await snapFor(list)).items.find(x => x.name === name);
  const generation = async (name) => (await item(name)).generation;
  const add = {kind:'add',name:'Synthetic cottage',operationId:randomUUID(),note:'5% fat, 500 g'};
  let result = await batch([add]);
  assert.equal(result.status,200); assert.equal(result.data.results[0].applied,true);
  let row = await item('Synthetic cottage');
  assert.equal(row.note,'5% fat, 500 g'); assert.equal(row.quantity,1); assert.equal(row.unit,'each');
  const quantity = {kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),quantity:0.75,unit:'kg'};
  result = await batch([quantity]); assert.equal(result.data.results[0].applied,true);
  row = await item('Synthetic cottage');
  assert.equal(row.quantity,0.75); assert.equal(row.unit,'kg'); assert.equal(row.note,'5% fat, 500 g');
  const noteOnly = {kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),note:'5% fat, 500 g, blue lid'};
  result = await batch([noteOnly]); assert.equal(result.data.results[0].applied,true);
  row = await item('Synthetic cottage');
  assert.equal(row.note,'5% fat, 500 g, blue lid'); assert.equal(row.quantity,0.75); assert.equal(row.unit,'kg');
  const cleared = {kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),note:''};
  result = await batch([cleared]); assert.equal(result.data.results[0].applied,true);
  assert.equal((await item('Synthetic cottage')).note,'');
  const full = {kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),quantity:2,unit:'each',note:'Two packs'};
  result = await batch([full]); assert.equal(result.data.results[0].applied,true);
  row = await item('Synthetic cottage');
  assert.equal(row.quantity,2); assert.equal(row.unit,'each'); assert.equal(row.note,'Two packs');
  const plain = {kind:'add',name:'Synthetic plain',operationId:randomUUID()};
  result = await batch([plain]); assert.equal(result.data.results[0].applied,true);
  assert.equal((await item('Synthetic plain')).note,'');
  assert.equal((await batch([{kind:'add',name:'Synthetic long',operationId:randomUUID(),note:'x'.repeat(161)}])).status,400);
  assert.equal((await batch([{kind:'add',name:'Synthetic control',operationId:randomUUID(),note:'bad\u0007'}])).status,400);
  assert.equal((await batch([{kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),quantity:3}])).status,400);
  assert.equal((await batch([{kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID()}])).status,400);
  assert.equal((await batch([{kind:'edit',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),note:'x'.repeat(161)}])).status,400);
  const buy = {kind:'buy',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID()};
  result = await batch([buy]); assert.equal(result.data.results[0].applied,true);
  const historyNote = {kind:'edit_history',name:'Synthetic cottage',generation:await generation('Synthetic cottage'),operationId:randomUUID(),note:'Two packs, last time'};
  result = await batch([historyNote]); assert.equal(result.data.results[0].applied,true);
  row = await item('Synthetic cottage');
  assert.equal(row.note,'Two packs, last time'); assert.equal(row.quantity,2); assert.equal(row.unit,'each');
  const untouched = {kind:'add',name:'Synthetic untouched',operationId:randomUUID()};
  assert.equal((await batch([untouched,{kind:'add',name:'Synthetic bad',operationId:randomUUID(),note:'x'.repeat(161)}])).status,400);
  assert.equal(await item('Synthetic untouched'),undefined);
});

test('agent role is bounded by its credential and human membership, not human ownership', async () => {
  await db.exec('delete from supreme_private.api_credentials; delete from supreme_private.api_owner_rate; delete from supreme_private.api_import_rate');
  const list=await as(owner,()=>create('Synthetic agent roles'));
  const invite=await as(owner,()=>scalar('select public.grocery_direct_share_link_for_role($1,true,$2) data',[list,'editor']));
  await as(otherMember,()=>scalar('select public.grocery_accept_invite($1) data',[invite.code]));
  const mint=(role,label='Role fixture')=>scalar('select public.supreme_create_agent_connection_for_role($1,$2,$3) data',[list,label,role]);
  const gateway=async run=>{try{await db.exec('set role supreme_api_gateway');return await run();}finally{await db.exec('reset role');}};
  const hash=value=>createHash('sha256').update(value).digest();
  const redeem=value=>gateway(()=>scalar('select supreme_gateway.redeem_agent_setup($1) data',[hash(value.code)]));
  const request=(token,action,{target=list,name=null,email=null}={})=>gateway(()=>scalar('select supreme_gateway.request($1,$2,$3,$4,$5,null,$6) data',[hash(token),action,target,randomUUID(),name,email]));
  const items=token=>gateway(()=>scalar('select supreme_gateway.request_items($1,$2,$3::jsonb) data',[hash(token),list,JSON.stringify([{kind:'add',name:'Synthetic pears',operationId:randomUUID()}])]));
  const importItems=token=>gateway(()=>scalar('select supreme_gateway.import_items($1,$2,$3,true,$4::jsonb) data',[hash(token),list,randomUUID(),JSON.stringify([{name:'Synthetic plums',status:'to_buy'}])]));
  await as(owner,()=>assert.rejects(()=>mint('owner'),{code:'22023'}));
  const readLink=await as(owner,()=>mint('reader','Reader fixture'));
  const legacy=await as(owner,()=>scalar('select public.supreme_create_api_token($1,$2,true,false) data',[list,'Legacy fixture']));
  const editorLink=await as(otherMember,()=>scalar('select public.supreme_create_agent_connection_for_role($1,$2) data',[list,'Editor fixture']));
  assert.equal(editorLink.role,'editor');
  const r=await redeem(readLink), e=await redeem(editorLink);
  assert.equal(r.data.role,'reader'); assert.equal(e.data.role,'editor');
  assert.equal((await redeem(editorLink)).status,401);
  const reader=r.data.accessToken, editor=e.data.accessToken;
  assert.equal((await request(reader,'lists')).data.lists[0].role,'reader');
  assert.equal((await request(editor,'lists')).data.lists[0].role,'editor');
  assert.equal((await request(reader,'read')).status,200);
  for (const action of ['add','buy','invite','export']) assert.equal((await request(reader,action,{name:'Synthetic grapes',email:emails.get(outsider)})).status,403);
  assert.equal((await items(reader)).status,403);
  assert.equal((await importItems(reader)).status,403);
  assert.equal((await request(editor,'add',{name:'Synthetic grapes'})).status,200);
  assert.equal((await items(editor)).status,200);
  assert.equal((await importItems(editor)).status,200);
  assert.equal((await request(editor,'export')).data.name,'Synthetic agent roles');
  assert.equal((await request(editor,'invite',{name:'owner',email:emails.get(outsider)})).status,400);
  const inviteReader=await request(editor,'invite',{name:'reader',email:emails.get(outsider)});
  assert.equal(inviteReader.status,200);
  await as(outsider,()=>scalar('select public.grocery_accept_invite($1) data',[inviteReader.data.invitationCode]));
  await as(outsider,()=>assert.rejects(()=>mint('reader'),{code:'42501'}));
  for (const action of ['delete','rename']) assert.equal((await request(editor,action)).status,404);
  assert.equal((await request(editor,'read',{target:randomUUID()})).status,404);
  assert.equal((await request(legacy.token,'export')).status,403);
  assert.equal((await request(legacy.token,'invite',{email:emails.get(outsider)})).status,403);
  assert.equal((await items(legacy.token)).status,200);
  await db.query("update public.grocery_members set role='reader' where list_id=$1 and user_id=$2",[list,otherMember]);
  assert.equal((await request(editor,'lists')).data.lists[0].role,'reader');
  assert.equal((await request(editor,'read')).status,200);
  assert.equal((await request(editor,'export')).status,403);
  assert.equal((await items(editor)).status,403);
  assert.equal((await importItems(editor)).status,403);
  await as(otherMember,()=>assert.rejects(()=>scalar('select public.supreme_issue_agent_setup($1) data',[editorLink.id]),{code:'42501'}));
});

test('unified shares keep the selected role and exactly one of the human and agent paths can consume a link', async () => {
  const list=await as(owner,()=>create('Unified share fixture'));
  const old=await as(owner,()=>scalar('select public.grocery_direct_share_link_for_role($1,true,$2) data',[list,'editor']));
  await db.exec(await readFile(new URL('../supabase/migrations/20261226000500_unified_share_links.sql',import.meta.url),'utf8'));
  const share=(role='editor')=>scalar('select public.grocery_unified_share_link($1,$2) data',[list,role]);
  const controls=()=>scalar('select public.grocery_share_controls($1) data',[list]);
  const join=code=>scalar('select public.grocery_accept_invite($1) data',[code]);
  const cancel=id=>scalar('select public.grocery_cancel_share_link($1,$2) data',[list,id]);
  const gateway=async run=>{try{await db.exec('set role supreme_api_gateway');return await run();}finally{await db.exec('reset role');}};
  const redeem=code=>gateway(()=>scalar('select supreme_gateway.redeem_share_link($1) data',[code]));
  const hash=token=>createHash('sha256').update(token).digest();
  const use=(token,action)=>gateway(()=>scalar('select supreme_gateway.request($1,$2,$3,$4,$5,null,null) data',[hash(token),action,list,randomUUID(),'Synthetic grapes']));
  const legacyAgent=await as(owner,()=>scalar('select public.supreme_create_api_token($1,$2,true,false) data',[list,'Earlier agent']));
  await as(owner,()=>assert.rejects(()=>share('owner'),{code:'22023'}));
  await as(null,()=>assert.rejects(()=>share(),{code:'42501'}));
  await as(owner,()=>assert.rejects(()=>scalar('select supreme_gateway.redeem_share_link($1) data',[old.code]),{code:'42501'}));
  assert.equal((await redeem(old.code)).status,401);
  const agentReader=await as(owner,()=>share('reader'));
  const humanEditor=await as(owner,()=>share());
  assert.notEqual(humanEditor.code,old.code);
  assert.notEqual(agentReader.code,humanEditor.code);
  assert.equal((await as(owner,()=>share('reader'))).code,agentReader.code);
  const before=await as(owner,controls);
  assert.equal(before.pending.length,2);
  assert.ok(before.pending.every(entry=>entry.id!==agentReader.code && entry.id!==humanEditor.code && !('code' in entry) && !('email' in entry)));
  assert.ok(before.agents.some(entry=>entry.id===legacyAgent.id && entry.limited && !entry.fromShare));
  assert.equal(await as(otherMember,()=>join(humanEditor.code)),list);
  assert.equal((await redeem(humanEditor.code)).status,401);
  assert.equal((await as(otherMember,controls)).pending.length,0);
  assert.equal(await as(otherMember,()=>cancel(before.pending.find(x=>x.role==='reader').id)),false);
  const read=await redeem(agentReader.code);
  assert.deepEqual({...read.data,accessToken:undefined},{accessToken:undefined,tokenType:'Bearer',listId:list,role:'reader'});
  assert.equal((await use(read.data.accessToken,'read')).status,200);
  assert.equal((await use(read.data.accessToken,'add')).status,403);
  assert.equal((await use(read.data.accessToken,'export')).status,403);
  assert.equal((await redeem(agentReader.code)).status,401);
  await as(outsider,()=>assert.rejects(()=>join(agentReader.code),{code:'42501'}));
  const pendingEditor=await as(otherMember,()=>share());
  const editor=await redeem(pendingEditor.code);
  assert.equal(editor.data.role,'editor');
  assert.equal((await use(editor.data.accessToken,'add')).status,200);
  assert.equal((await use(editor.data.accessToken,'export')).status,200);
  assert.equal((await use(editor.data.accessToken,'delete')).status,404);
  const root=(await as(otherMember,controls)).agents.find(e=>e.fromShare);
  assert.equal(root.role,'editor');
  assert.equal((await as(owner,controls)).agents.some(agent=>agent.id===root.id),false);
  assert.equal(await as(owner,()=>scalar('select public.supreme_revoke_api_token($1) data',[root.id])),false);
  assert.equal(await as(otherMember,()=>scalar('select public.supreme_revoke_api_token($1) data',[root.id])),true);
  assert.equal((await use(editor.data.accessToken,'read')).status,401);
  assert.equal((await use(legacyAgent.token,'read')).status,200);
  assert.equal(await as(outsider,()=>join(old.code)),list);
});

test('unified invitations keep reserved, canceled, expired, permission and quota cases separate', async () => {
  await db.exec('delete from supreme_private.api_credentials; delete from supreme_private.api_owner_rate');
  const list=await as(owner,()=>create('Unified share limits fixture'));
  const share=role=>as(owner,()=>scalar('select public.grocery_unified_share_link($1,$2) data',[list,role]));
  const controls=()=>as(owner,()=>scalar('select public.grocery_share_controls($1) data',[list]));
  const join=code=>as(outsider,()=>scalar('select public.grocery_accept_invite($1) data',[code]));
  const redeem=async code=>{try{await db.exec('set role supreme_api_gateway');return await scalar('select supreme_gateway.redeem_share_link($1) data',[code]);}finally{await db.exec('reset role');}};
  const reserved=await share('reader');
  await db.query('update supreme_private.list_invites set email=$2 where code=$1',[reserved.code,emails.get(outsider)]);
  assert.equal((await redeem(reserved.code)).status,401);
  assert.equal((await controls()).pending.find(inv=>inv.role==='reader').reserved,true);
  const fresh=await share('reader');
  assert.notEqual(fresh.code,reserved.code);
  assert.equal(await join(reserved.code),list);
  await as(outsider,()=>assert.rejects(()=>scalar('select public.grocery_share_controls($1) data',[list]),{code:'42501'}));
  const handle=(await controls()).pending.find(inv=>inv.role==='reader').id;
  assert.equal(await as(owner,()=>scalar('select public.grocery_cancel_share_link($1,$2) data',[list,handle])),true);
  assert.equal((await redeem(fresh.code)).status,401);
  await assert.rejects(()=>join(fresh.code),{code:'42501'});
  const expired=await share('reader');
  await db.query("update supreme_private.list_invites set expires_at=now()-interval '1 second' where code=$1",[expired.code]);
  assert.equal((await redeem(expired.code)).status,401);
  const threshold=await share('editor');
  for(let i=0;i<5;i++) await as(owner,()=>scalar('select public.supreme_create_api_token($1,$2,true,false) data',[list,`Synthetic legacy key ${i}`]));
  assert.deepEqual(await redeem(threshold.code),{status:409,error:'connection_limit'});
  const available=await controls();
  assert.equal(available.pending.some(inv=>inv.role==='editor'),true);
  assert.equal(available.agents.length,5);
  await as(owner,()=>scalar('select public.supreme_revoke_api_token($1) data',[available.agents[0].id]));
  assert.equal((await redeem(threshold.code)).status,200);
  assert.equal((await controls()).pending.some(inv=>inv.role==='editor'),false);
  assert.equal((await redeem(randomUUID())).status,401);
});

test('friend referrals are app-only links that last a year and are capped by joined friends', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261226000600_friend_invitation_pilot.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261231000100_friend_invite_year_links.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261231000200_share_links_onboard_any_member.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261231000300_invite_review_fixes.sql',import.meta.url),'utf8'));
  const issue=actor=>as(actor,()=>scalar('select public.supreme_copy_friend_invite() data'));
  const tally=actor=>as(actor,()=>scalar('select public.supreme_friend_invite_state() data'));
  const open=code=>as(null,()=>scalar('select public.supreme_invitation_open($1,true) data',[code]));
  const prepare=async(code,email)=>{try{await db.exec('set role supreme_api_gateway');return await scalar("select supreme_gateway.prepare_google_invite('app',$1,$2) data",[code,email]);}finally{await db.exec('reset role');}};
  await db.exec('update supreme_private.account_capacity set account_limit=registered+1 where singleton');
  await assert.rejects(()=>issue(null),{code:'42501'});
  await assert.rejects(()=>issue(unconfirmed),{code:'42501'});
  assert.equal(await scalar("select has_function_privilege('anon','supreme_gateway.prepare_google_invite(text,uuid,text)','EXECUTE') data"),false);
  const one=await issue(outsider), two=await issue(owner);
  assert.equal(one.state,'ready'); assert.equal(one.used,0); assert.equal(one.limit,10);
  assert.equal(two.state,'ready'); assert.equal(two.limit,null);
  assert.ok(Date.parse(one.expiresAt)-Date.now()>300*86400_000,'a member link lasts a year');
  assert.notEqual((await issue(outsider)).code,one.code,'each copy is a different link');
  assert.notEqual(two.code,one.code);
  assert.deepEqual(await tally(outsider),{used:0,limit:10});
  assert.equal(await open(one.code),true);
  assert.equal(await open(randomUUID()),false);
  const first='friend-first@example.invalid', second='friend-second@example.invalid';
  assert.equal(await prepare(one.code,emails.get(otherMember)),'existing');
  assert.equal(await prepare(one.code,first),'new');
  assert.equal(await prepare(one.code,second),'unavailable');
  assert.equal(await prepare(two.code,first),'unavailable');
  assert.equal(await prepare(two.code,second),'new');
  assert.deepEqual(await hook(first,'google'),{});
  assert.deepEqual(await hook(second,'google'),{});
  assert.equal((await hook(first,'email')).error.http_code,403);
  assert.equal((await hook('somebody@example.invalid','google')).error.http_code,403);
  const id=randomUUID();
  const insert=(user,email)=>db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[user,email,{provider:'google'}]);
  await insert(id,first);
  await assert.rejects(()=>insert(randomUUID(),second),{code:'23514'});
  assert.equal(await prepare(two.code,second),'full');
  assert.equal(await prepare(two.code,first),'existing');
  assert.equal(await open(one.code),false);
  assert.equal(await open(two.code),true);
  await as(id,async()=>{
    assert.deepEqual(await scalar('select public.grocery_list_directory() data'),[]);
    assert.equal(await scalar('select public.grocery_can_create_list() data'),true);
    assert.deepEqual(await scalar('select public.supreme_copy_friend_invite() data'),{state:'full'});
  });
  // A used link is replaced by a fresh one; the tally counts joined friends only.
  await db.exec('update supreme_private.account_capacity set account_limit=1000 where singleton');
  const next=await issue(outsider);
  assert.equal(next.state,'ready'); assert.notEqual(next.code,one.code); assert.equal(next.used,1);
  // Ten joined friends is the cap for a member; an admin keeps inviting.
  await db.query("insert into supreme_private.friend_invites(issuer,used_at) select $1, now() from generate_series(1,9)",[outsider]);
  assert.deepEqual(await tally(outsider),{used:10,limit:10});
  assert.deepEqual(await issue(outsider),{state:'capped',used:10,limit:10});
  // Both app admins stay uncapped: an admin is anyone on the admin list.
  assert.equal((await tally(otherMember)).limit,null);
  assert.equal(await prepare(next.code,'third-friend@example.invalid'),'unavailable');
  assert.equal((await hook('third-friend@example.invalid','google')).error.http_code,403);
  const adminNext=await issue(owner);
  assert.equal(adminNext.state,'ready'); assert.equal(adminNext.limit,null);
  assert.notEqual(adminNext.code,two.code);
  assert.equal(await prepare(adminNext.code,'fourth-friend@example.invalid'),'new');
  assert.deepEqual(await hook('fourth-friend@example.invalid','google'),{});
});

test('any member share link can onboard, and that join counts toward the same cap', async () => {
  await db.exec(await readFile(new URL('../supabase/migrations/20261231000200_share_links_onboard_any_member.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261231000300_invite_review_fixes.sql',import.meta.url),'utf8'));
  const member=randomUUID();
  await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[member,'share-member@example.invalid']);
  const list=await as(owner,()=>create('Onboarding share fixture'));
  await db.query("insert into public.grocery_members(list_id,user_id,role) values($1,$2,'editor') on conflict do nothing",[list,member]);
  const share=role=>as(member,()=>scalar('select public.grocery_unified_share_link($1,$2) data',[list,role]));
  const tally=actor=>as(actor,()=>scalar('select public.supreme_friend_invite_state() data'));
  const prep=(code,address)=>scalar('select public.grocery_prepare_share_signup($1,$2) data',[code,address]);
  const link=await share('editor');
  assert.equal(link.mayOnboard,true,'a plain member can onboard through a list link');
  assert.deepEqual(await tally(member),{used:0,limit:10});
  const guest='shared-guest@example.invalid';
  assert.equal(await prep(link.code,guest),true);
  assert.deepEqual(await hook(guest,'google'),{});
  const id=randomUUID();
  await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,guest,{provider:'google'}]);
  assert.equal(await scalar('select count(*)::int data from supreme_private.list_invites where code=$1 and signup_at is not null',[link.code]),1);
  assert.deepEqual(await tally(member),{used:1,limit:10},'the join counts toward the ten');
  const spare=await share('reader');
  await db.query("insert into supreme_private.friend_invites(issuer,used_at) select $1, now() from generate_series(1,9)",[member]);
  assert.deepEqual(await tally(member),{used:10,limit:10});
  const capped=await share('reader');
  assert.equal(capped.mayOnboard,false);
  assert.equal(await prep(capped.code,'capped-guest@example.invalid'),false);
  assert.equal((await hook('capped-guest@example.invalid','google')).error.http_code,403);
  // Even a reservation that slipped in is refused at insert time, so the cap holds under a race.
  assert.equal(spare.mayOnboard,true);
  await db.query("update supreme_private.list_invites set email='eleventh@example.invalid' where code=$1",[spare.code]);
  await db.exec('begin');
  await assert.rejects(()=>db.query("insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)",
    [randomUUID(),'eleventh@example.invalid',{provider:'google'}]),{code:'P0001'});
  await db.exec('rollback');
  assert.equal(await scalar("select count(*)::int data from auth.users where email='eleventh@example.invalid'"),0);
  assert.deepEqual(await tally(member),{used:10,limit:10},'a refused join is rolled back, not counted');
});
