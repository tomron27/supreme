begin;

create schema supreme_private;
revoke all on schema supreme_private from public, anon, authenticated;

-- One household list for this deployment. Publishing only this small row sends
-- a version signal, not grocery contents, through Realtime.
create table public.grocery_lists (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true unique check (singleton),
  revision bigint not null default 0 check (revision >= 0)
);
create table public.grocery_members (
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (list_id, user_id)
);
create table supreme_private.items (
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  name text collate "C" not null check (char_length(name) between 1 and 80 and name is nfc normalized),
  active boolean not null,
  removed boolean not null default false check (not (active and removed)),
  generation uuid not null,
  quantity integer not null check (quantity between 1 and 999),
  note text not null check (char_length(note) <= 160),
  active_rank bigint not null,
  last_bought bigint,
  primary key (list_id, name)
);
create table supreme_private.purchases (
  list_id uuid not null,
  name text collate "C" not null,
  revision bigint not null,
  quantity integer not null check (quantity between 1 and 999),
  note text not null check (char_length(note) <= 160),
  primary key (list_id, name, revision),
  foreign key (list_id, name) references supreme_private.items(list_id, name) on delete cascade
);
create table supreme_private.operation_receipts (
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  actor uuid not null,
  operation_id uuid not null,
  applied boolean not null default false,
  primary key (list_id, actor, operation_id)
);

alter table public.grocery_lists enable row level security;
alter table public.grocery_members enable row level security;
alter table supreme_private.items enable row level security;
alter table supreme_private.purchases enable row level security;
alter table supreme_private.operation_receipts enable row level security;
revoke all on public.grocery_lists, public.grocery_members from public, anon, authenticated;
revoke all on all tables in schema supreme_private from public, anon, authenticated;
grant select on public.grocery_members, public.grocery_lists to authenticated;
create policy grocery_own_membership on public.grocery_members for select to authenticated
  using (user_id = (select auth.uid()));
create policy grocery_member_list on public.grocery_lists for select to authenticated
  using (exists (select 1 from public.grocery_members m where m.list_id = grocery_lists.id and m.user_id = (select auth.uid())));

insert into public.grocery_lists default values;
alter publication supabase_realtime add table public.grocery_lists;

-- A single statement reads the revision and all its data in the same snapshot.
create function supreme_private.read_list(p_list uuid)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'id', l.id, 'revision', l.revision,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'name', i.name, 'active', i.active, 'removed', i.removed, 'generation', i.generation,
      'quantity', i.quantity, 'note', i.note, 'rank', i.active_rank,
      'lastBought', i.last_bought,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('quantity', p.quantity, 'note', p.note)
        order by p.revision desc) from supreme_private.purchases p
        where p.list_id = i.list_id and p.name = i.name), '[]'::jsonb)
    ) order by i.name) from supreme_private.items i where i.list_id = l.id), '[]'::jsonb)
  ) from public.grocery_lists l where l.id = p_list;
$$;
revoke all on function supreme_private.read_list(uuid) from public, anon, authenticated;

create function public.grocery_snapshot()
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select supreme_private.read_list(m.list_id) from public.grocery_members m
  where m.user_id = (select auth.uid());
$$;
revoke all on function public.grocery_snapshot() from public, anon, authenticated;
grant execute on function public.grocery_snapshot() to authenticated;

create function public.grocery_apply(
  p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid default null, p_quantity integer default null, p_note text default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_list uuid;
  v_revision bigint;
  v_item supreme_private.items%rowtype;
  v_exists boolean;
  v_applied boolean := false;
begin
  -- Serializes two household devices, including compound purchase + history writes.
  select l.id, l.revision + 1 into v_list, v_revision
    from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where m.user_id = v_actor for update of l;
  if v_list is null then
    raise insufficient_privilege using message = 'No grocery list membership';
  end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('add', 'edit', 'buy', 'remove', 'undo')
    or p_name is null or char_length(p_name) not between 1 and 80 or p_name is not nfc normalized
    or p_name <> btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    or (p_kind <> 'add' and p_generation is null)
    or (p_kind = 'edit' and (p_quantity is null or p_quantity not between 1 and 999
        or p_note is null or char_length(p_note) > 160)) then
    raise invalid_parameter_value using message = 'Invalid grocery operation';
  end if;
  insert into supreme_private.operation_receipts (list_id, actor, operation_id) values (v_list, v_actor, p_operation_id)
    on conflict do nothing;
  if not found then
    select r.applied into v_applied from supreme_private.operation_receipts r
      where r.list_id = v_list and r.actor = v_actor and r.operation_id = p_operation_id;
    return jsonb_build_object('applied', v_applied, 'snapshot', supreme_private.read_list(v_list));
  end if;

  select * into v_item from supreme_private.items i where i.list_id = v_list and i.name = p_name;
  v_exists := found;
  if p_kind = 'add' then
    if not v_exists and p_generation is null then
      insert into supreme_private.items values (v_list, p_name, true, false, p_operation_id, 1, '', v_revision, null);
      v_applied := true;
    elsif not v_item.active and v_item.generation = p_generation then
      update supreme_private.items set active = true, removed = false, active_rank = v_revision, generation = p_operation_id,
        quantity = case when last_bought is null then 1 else quantity end,
        note = case when last_bought is null then '' else note end
        where list_id = v_list and name = p_name;
      v_applied := true;
    end if;
  elsif v_exists and v_item.generation = p_generation then
    if p_kind = 'undo' and v_item.removed then
      update supreme_private.items set active = true, removed = false, generation = p_operation_id where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'edit' and v_item.active then
      update supreme_private.items set quantity = p_quantity, note = p_note where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'remove' and v_item.active then
      update supreme_private.items set active = false, removed = true, generation = p_operation_id where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'buy' and v_item.active then
      update supreme_private.items set active = false, generation = p_operation_id, last_bought = v_revision
        where list_id = v_list and name = p_name;
      insert into supreme_private.purchases values (v_list, p_name, v_revision, v_item.quantity, v_item.note);
      delete from supreme_private.purchases p where p.list_id = v_list and p.name = p_name
        and p.revision in (select old.revision from supreme_private.purchases old
          where old.list_id = v_list and old.name = p_name order by old.revision desc offset 20);
      v_applied := true;
    end if;
  end if;

  if v_applied then
    update public.grocery_lists set revision = v_revision where id = v_list;
    update supreme_private.operation_receipts set applied = true
      where list_id = v_list and actor = v_actor and operation_id = p_operation_id;
  end if;
  -- Calling a stable helper in a new statement sees the writes above.
  return jsonb_build_object('applied', v_applied,
    'snapshot', supreme_private.read_list(v_list));
end;
$$;
revoke all on function public.grocery_apply(uuid, text, text, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.grocery_apply(uuid, text, text, uuid, integer, text) to authenticated;

commit;
