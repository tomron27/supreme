begin;

alter table supreme_private.items
  drop constraint items_quantity_check,
  alter column quantity type numeric(6,3),
  add column unit text not null default 'each' check (unit in ('each', 'kg')),
  add constraint items_unit_quantity_check check (quantity between .001 and 999 and (unit = 'kg' or quantity = trunc(quantity)));
alter table supreme_private.purchases
  drop constraint purchases_quantity_check,
  alter column quantity type numeric(6,3),
  add column unit text not null default 'each' check (unit in ('each', 'kg')),
  add constraint purchases_unit_quantity_check check (quantity between .001 and 999 and (unit = 'kg' or quantity = trunc(quantity))),
  drop constraint purchases_list_id_name_fkey,
  add constraint purchases_item_fkey foreign key (list_id, name)
    references supreme_private.items(list_id, name) on update cascade on delete cascade;

create or replace function supreme_private.read_list(p_list uuid)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'id', l.id, 'revision', l.revision,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'name', i.name, 'active', i.active, 'removed', i.removed, 'generation', i.generation,
      'quantity', i.quantity, 'note', i.note, 'unit', i.unit, 'rank', i.active_rank,
      'lastBought', i.last_bought,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('quantity', p.quantity, 'note', p.note, 'unit', p.unit)
        order by p.revision desc) from supreme_private.purchases p
        where p.list_id = i.list_id and p.name = i.name), '[]'::jsonb)
    ) order by i.name) from supreme_private.items i where i.list_id = l.id), '[]'::jsonb)
  ) from public.grocery_lists l where l.id = p_list;
$$;

drop function public.grocery_apply(uuid, text, text, uuid, integer, text);

create function public.grocery_apply(
  p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid default null, p_quantity numeric default null, p_note text default null,
  p_new_name text default null, p_unit text default 'each'
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_list uuid;
  v_revision bigint;
  v_item supreme_private.items%rowtype;
  v_exists boolean;
  v_target text := coalesce(p_new_name, p_name);
  v_can_rename boolean := false;
  v_applied boolean := false;
begin
  -- Serializes two household devices, including compound purchase + history writes.
  select l.id, l.revision + 1 into v_list, v_revision
    from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where m.user_id = v_actor for update of l;
  if v_list is null then
    raise insufficient_privilege using message = 'No grocery list membership';
  end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('add', 'edit', 'edit_history', 'delete', 'delete_history', 'buy', 'remove', 'undo')
    or p_name is null or char_length(p_name) not between 1 and 80 or p_name is not nfc normalized
    or p_name <> btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    or (p_kind <> 'add' and p_generation is null)
    or (p_kind in ('edit', 'edit_history') and (
      p_unit is null or p_unit not in ('each', 'kg') or p_quantity is null or p_quantity > 999
      or (p_unit = 'each' and (p_quantity < 1 or trunc(p_quantity) <> p_quantity))
      or (p_unit = 'kg' and (p_quantity < .001 or round(p_quantity, 3) <> p_quantity))
      or p_note is null or char_length(p_note) > 160
      or char_length(v_target) not between 1 and 80 or v_target is not nfc normalized
      or v_target <> btrim(v_target, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    )) then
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
      insert into supreme_private.items (list_id, name, active, removed, generation, quantity, note, active_rank, last_bought)
        values (v_list, p_name, true, false, p_operation_id, 1, '', v_revision, null);
      v_applied := true;
    elsif not v_item.active and v_item.generation = p_generation then
      update supreme_private.items set active = true, removed = false, active_rank = v_revision, generation = p_operation_id,
        quantity = case when last_bought is null then 1 else quantity end,
        note = case when last_bought is null then '' else note end,
        unit = case when last_bought is null then 'each' else unit end
        where list_id = v_list and name = p_name;
      v_applied := true;
    end if;
  elsif v_exists and v_item.generation = p_generation then
    if p_kind = 'undo' and v_item.removed then
      update supreme_private.items set active = true, removed = false, generation = p_operation_id where list_id = v_list and name = p_name;
      v_applied := true;
    elsif (p_kind = 'edit' and v_item.active) or
          (p_kind = 'edit_history' and not v_item.active and v_item.last_bought is not null) then
      if v_target <> p_name then
        -- A removed, never bought name has no saved metadata to keep. An active
        -- name or real history record cannot be overwritten by a rename.
        delete from supreme_private.items where list_id = v_list and name = v_target and not active and last_bought is null;
        select not exists(select 1 from supreme_private.items where list_id = v_list and name = v_target) into v_can_rename;
      end if;
      if v_target = p_name or v_can_rename then
        update supreme_private.items set name = v_target, quantity = p_quantity, note = p_note, unit = p_unit,
          generation = case when v_target <> p_name then p_operation_id else generation end
          where list_id = v_list and name = p_name;
        v_applied := true;
      end if;
    elsif (p_kind = 'delete' and v_item.active) or
          (p_kind = 'delete_history' and not v_item.active and v_item.last_bought is not null) then
      delete from supreme_private.items where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'remove' and v_item.active then
      update supreme_private.items set active = false, removed = true, generation = p_operation_id where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'buy' and v_item.active then
      update supreme_private.items set active = false, generation = p_operation_id, last_bought = v_revision
        where list_id = v_list and name = p_name;
      insert into supreme_private.purchases (list_id, name, revision, quantity, note, unit)
        values (v_list, p_name, v_revision, v_item.quantity, v_item.note, v_item.unit);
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
revoke all on function public.grocery_apply(uuid, text, text, uuid, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.grocery_apply(uuid, text, text, uuid, numeric, text, text, text) to authenticated;

commit;
