begin;

-- Existing human members and existing invitation links retain their roles.
-- A human owner remains required, and no receipt can turn a reader into an editor.
alter table public.grocery_members drop constraint grocery_members_role_check;
alter table public.grocery_members add constraint grocery_members_role_check check (role in ('owner','editor','reader'));
alter table supreme_private.list_invites add column share_role text not null default 'editor'
  check (share_role in ('editor','reader'));

create or replace function supreme_private.apply_list(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid default null, p_quantity numeric default null, p_note text default null,
  p_new_name text default null, p_unit text default 'each',
  p_before text default null, p_before_generation uuid default null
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
  v_front_rank bigint;
begin
  -- Serialize writes only within the authorized target list.
  select l.id, l.revision + 1 into v_list, v_revision
    from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where l.id = p_list and m.user_id=v_actor and m.role in ('owner','editor') for update of l;
  if v_list is null then
    raise insufficient_privilege using message = 'No grocery list membership';
  end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('add', 'edit', 'edit_history', 'delete', 'delete_history', 'buy', 'remove', 'undo', 'move')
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
    select coalesce(max(i.active_rank), 0) + 1 into v_front_rank from supreme_private.items i where i.list_id=v_list;
    if not v_exists and p_generation is null then
      insert into supreme_private.items (list_id, name, active, removed, generation, quantity, note, active_rank, last_bought)
        values (v_list, p_name, true, false, p_operation_id, 1, '', v_front_rank, null);
      v_applied := true;
    elsif not v_item.active and v_item.generation = p_generation then
      update supreme_private.items set active = true, removed = false, active_rank = case when last_bought is null then v_front_rank else active_rank end, generation = p_operation_id,
        quantity = case when last_bought is null then 1 else quantity end,
        note = case when last_bought is null then '' else note end,
        unit = case when last_bought is null then 'each' else unit end
        where list_id = v_list and name = p_name;
      v_applied := true;
    end if;
  elsif v_exists and v_item.generation = p_generation then
    if p_kind = 'move' and v_item.active and (
      (p_before is null and p_before_generation is null) or
      (p_before <> p_name and exists(select 1 from supreme_private.items a
        where a.list_id=v_list and a.name=p_before and a.active and a.generation=p_before_generation))
    ) then
      -- Active, bought and removed rows share one latent To Buy order. Moves
      -- place the item relative to the chosen visible slot, without discarding
      -- parked neighbours; Bought itself is ordered strictly by purchase time.
      with ordered as (
        select i.name, row_number() over (order by i.active_rank desc, i.name) * 2 as pos
          from supreme_private.items i where i.list_id=v_list and i.name<>p_name
      ), with_moved as (
        select o.name, o.pos from ordered o union all
        select p_name, coalesce((select o.pos - 1 from ordered o where o.name=p_before),
          (select coalesce(max(o.pos), 0) + 1 from ordered o))
      ), ranked as (
        select t.name, (select coalesce(max(a.active_rank), 0) from supreme_private.items a where a.list_id=v_list)
          + row_number() over (order by t.pos desc) as rank from with_moved t
      ) update supreme_private.items i set active_rank=r.rank from ranked r where i.list_id=v_list and i.name=r.name;
      v_applied := true;
    elsif p_kind = 'undo' and v_item.removed then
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

create or replace function public.grocery_patch_item_for(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text, p_generation uuid,
  p_patch jsonb, p_bought_generation uuid default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_item supreme_private.items%rowtype;
  v_receipt boolean;
  v_result jsonb;
  v_new_name text;
  v_quantity numeric;
  v_unit text;
  v_note text;
  v_measure jsonb;
  v_current_measure jsonb;
  v_note_change jsonb;
  v_conflict boolean := false;
begin
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor and m.role in ('owner','editor') for update of l;
  if not found then raise insufficient_privilege using message='No grocery list membership'; end if;

  if p_operation_id is null or p_generation is null or p_name is null
    or p_kind is null or p_kind not in ('edit','edit_history')
    or jsonb_typeof(p_patch) is distinct from 'object' or p_patch='{}'::jsonb
    or octet_length(p_patch::text)>8192 or p_patch-array['name','note','measure','boughtBefore']<>'{}'::jsonb then
    raise invalid_parameter_value using message='Invalid grocery edit patch';
  end if;
  if p_patch?'name' and jsonb_typeof(p_patch->'name') is distinct from 'string' then
    raise invalid_parameter_value using message='Invalid grocery rename';
  end if;
  v_new_name := coalesce(p_patch->>'name',p_name);
  if (p_bought_generation is not null) <> (p_patch?'boughtBefore')
    or (p_bought_generation is not null and (v_new_name=p_name or
      jsonb_typeof(p_patch->'boughtBefore') is distinct from 'object')) then
    raise invalid_parameter_value using message='Invalid bought replacement';
  end if;
  if p_patch?'note' then
    v_note_change := p_patch->'note';
    if jsonb_typeof(v_note_change) is distinct from 'object' or v_note_change-array['before','after']<>'{}'::jsonb
      or jsonb_typeof(v_note_change->'before') is distinct from 'string'
      or jsonb_typeof(v_note_change->'after') is distinct from 'string'
      or char_length(v_note_change->>'after')>160 then
      raise invalid_parameter_value using message='Invalid grocery note change';
    end if;
  end if;
  if p_patch?'measure' then
    v_measure := p_patch->'measure';
    if jsonb_typeof(v_measure) is distinct from 'object' or v_measure-array['before','after']<>'{}'::jsonb
      or jsonb_typeof(v_measure->'before') is distinct from 'object'
      or jsonb_typeof(v_measure->'after') is distinct from 'object'
      or exists(select 1 from jsonb_each(v_measure) part where part.value-array['quantity','unit']<>'{}'::jsonb
        or jsonb_typeof(part.value->'quantity') is distinct from 'number'
        or coalesce(part.value->>'unit','') not in ('each','kg')) then
      raise invalid_parameter_value using message='Invalid grocery quantity change';
    end if;
  end if;

  select r.applied into v_receipt from supreme_private.operation_receipts r
    where r.list_id=p_list and r.actor=v_actor and r.operation_id=p_operation_id;
  if found then
    return jsonb_build_object('applied',v_receipt,'snapshot',supreme_private.read_list(p_list));
  end if;
  select * into v_item from supreme_private.items i where i.list_id=p_list and i.name=p_name;
  if not found or v_item.generation<>p_generation or (p_kind='edit' and not v_item.active)
    or (p_kind='edit_history' and (v_item.active or v_item.last_bought is null)) then
    v_conflict := true;
  else
    v_quantity := v_item.quantity;
    v_unit := v_item.unit;
    v_note := v_item.note;
    if v_note_change is not null then
      v_conflict := v_note<>v_note_change->>'before' and v_note<>v_note_change->>'after';
      v_note := v_note_change->>'after';
    end if;
    if v_measure is not null then
      v_current_measure := jsonb_build_object('quantity',v_quantity,'unit',v_unit);
      v_conflict := v_conflict or (v_current_measure<>v_measure->'before' and v_current_measure<>v_measure->'after');
      v_quantity := (v_measure->'after'->>'quantity')::numeric;
      v_unit := v_measure->'after'->>'unit';
    end if;
  end if;

  if not v_conflict and p_bought_generation is not null then
    -- The confirmation also predates any same-generation target edits.
    v_conflict := not exists(select 1 from supreme_private.items i where i.list_id=p_list and i.name=v_new_name
      and i.generation=p_bought_generation and not i.active and i.last_bought is not null
      and jsonb_build_object('quantity',i.quantity,'unit',i.unit,'note',i.note)=p_patch->'boughtBefore');
  end if;
  if not v_conflict then
    if p_bought_generation is null then
      return supreme_private.apply_list(p_list,p_operation_id,p_kind,p_name,p_generation,
        v_quantity,v_note,v_new_name,v_unit,null,null);
    end if;
    v_result := public.grocery_replace_bought_for(p_list,p_operation_id,p_kind,p_name,p_generation,
      v_quantity,v_note,v_new_name,v_unit,p_bought_generation);
    if (v_result->>'applied')::boolean is true then return v_result; end if;
  end if;
  -- A lost response may be retried after the row changes again. A rejected
  -- edit must never unexpectedly become eligible on that later retry.
  insert into supreme_private.operation_receipts(list_id,actor,operation_id,applied)
    values(p_list,v_actor,p_operation_id,false) on conflict do nothing;
  return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(p_list));
end;
$$;

create or replace function public.grocery_replace_bought_for(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid, p_quantity numeric, p_note text, p_new_name text,
  p_unit text, p_bought_generation uuid
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_list uuid;
  v_receipt boolean;
  v_result jsonb;
begin
  select l.id into v_list from public.grocery_lists l
    join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor and m.role in ('owner','editor') for update of l;
  if v_list is null then
    raise insufficient_privilege using message = 'No grocery list membership';
  end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('edit','edit_history') or
     p_name is null or p_new_name is null or p_name=p_new_name or
     p_generation is null or p_bought_generation is null then
    raise invalid_parameter_value using message = 'Invalid bought replacement';
  end if;
  select r.applied into v_receipt from supreme_private.operation_receipts r
    where r.list_id=v_list and r.actor=v_actor and r.operation_id=p_operation_id;
  if found then
    return jsonb_build_object('applied',v_receipt,'snapshot',supreme_private.read_list(v_list));
  end if;
  if not exists(select 1 from supreme_private.items i where i.list_id=v_list and i.name=p_name
      and i.generation=p_generation and ((p_kind='edit' and i.active) or
      (p_kind='edit_history' and not i.active and i.last_bought is not null))) then
    return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(v_list));
  end if;
  delete from supreme_private.items i where i.list_id=v_list and i.name=p_new_name
    and i.generation=p_bought_generation and not i.active and i.last_bought is not null;
  if not found then
    return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(v_list));
  end if;
  -- The ordinary write validates input and keeps the source's rank and purchase
  -- history. An exception rolls back the target deletion as well as the edit.
  v_result := supreme_private.apply_list(v_list,p_operation_id,p_kind,p_name,p_generation,
    p_quantity,p_note,p_new_name,p_unit,null,null);
  if (v_result->>'applied')::boolean is distinct from true then
    raise check_violation using message = 'Bought replacement was not applied';
  end if;
  return v_result;
end;
$$;

create or replace function public.grocery_move_slots_for(p_list uuid,p_operation_id uuid,p_name text,p_before text,p_cohort jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_actor uuid := auth.uid(); next_revision bigint; current_cohort jsonb;
  old_names text[]; new_names text[]; anchor int; applied boolean := false;
begin
  select l.revision + 1 into next_revision from public.grocery_lists l
    join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor and m.role in ('owner','editor') for update of l;
  if next_revision is null then raise insufficient_privilege using message='No grocery list membership'; end if;
  if p_operation_id is null or p_name is null or p_before=p_name or jsonb_typeof(p_cohort) is distinct from 'array' then
    raise invalid_parameter_value using message='Invalid slot move';
  end if;
  if jsonb_array_length(p_cohort) not between 2 and 2000 or exists (
      select 1 from jsonb_array_elements(p_cohort) e
      where jsonb_typeof(e->'name') is distinct from 'string' or jsonb_typeof(e->'generation') is distinct from 'string'
    ) then raise invalid_parameter_value using message='Invalid slot move'; end if;
  old_names := array(select e->>'name' from jsonb_array_elements(p_cohort) with ordinality as a(e,ord) order by ord);
  if not p_name=any(old_names) or (p_before is not null and not p_before=any(old_names)) then
    raise invalid_parameter_value using message='Invalid slot move';
  end if;
  insert into supreme_private.operation_receipts(list_id,actor,operation_id) values(p_list,v_actor,p_operation_id) on conflict do nothing;
  if not found then
    select r.applied into applied from supreme_private.operation_receipts r
      where r.list_id=p_list and r.actor=v_actor and r.operation_id=p_operation_id;
    return jsonb_build_object('applied',applied,'snapshot',supreme_private.read_list(p_list));
  end if;
  select jsonb_agg(jsonb_build_object('name',i.name,'generation',i.generation) order by i.active_rank desc,i.name)
    into current_cohort from supreme_private.items i where i.list_id=p_list and i.active and i.name=any(old_names);
  if current_cohort=p_cohort then
    anchor:=coalesce(array_position(old_names,p_before)*2-1,cardinality(old_names)*2+1);
    new_names:=array(select n.name from (
      select a.name,a.ord*2 as pos from unnest(old_names) with ordinality a(name,ord) where a.name<>p_name
      union all select p_name,anchor
    ) n order by n.pos);
    if new_names<>old_names then
      with ranked as (
        select i.name,i.active_rank,row_number() over(order by i.active_rank desc,i.name) as pos
        from supreme_private.items i where i.list_id=p_list
      ), slots as (
        select a.name, r.pos from ranked r join unnest(old_names) with ordinality b(name,ord) on b.name=r.name
          join unnest(new_names) with ordinality a(name,ord) on a.ord=b.ord
        union all select r.name,r.pos from ranked r where not r.name=any(old_names)
      ), next_ranks as (
        select s.name,(select max(active_rank) from ranked)+row_number() over(order by s.pos desc) as new_rank from slots s
      ) update supreme_private.items i set active_rank=n.new_rank from next_ranks n where i.list_id=p_list and i.name=n.name;
      update public.grocery_lists set revision=next_revision where id=p_list;
      update supreme_private.operation_receipts r set applied=true where r.list_id=p_list and r.actor=v_actor and r.operation_id=p_operation_id;
      applied:=true;
    end if;
  end if;
  return jsonb_build_object('applied',applied,'snapshot',supreme_private.read_list(p_list));
end $$;

create function public.grocery_can_export(p_list uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists (select 1 from public.grocery_members m where m.list_id=p_list and m.user_id=auth.uid() and m.role in ('owner','editor'));
$$;
revoke all on function public.grocery_can_export(uuid) from public,anon,authenticated;
grant execute on function public.grocery_can_export(uuid) to authenticated;

create or replace function public.grocery_direct_share_link_for_role(p_list uuid, p_create boolean, p_role text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid:=auth.uid(); i supreme_private.list_invites%rowtype;
begin
  if p_create is null or p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value; end if;
  if p_create then
    perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
      where l.id=p_list and m.user_id=actor and m.role in ('owner','editor') for update of l;
  else
    perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role in ('owner','editor');
  end if;
  if not found then raise insufficient_privilege using message='List editor required'; end if;
  select * into i from supreme_private.list_invites li where li.list_id=p_list and li.issued_by=actor and li.bearer_link and li.share_role=p_role
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() order by li.created_at desc limit 1;
  if not found then
    if not p_create then return null; end if;
    delete from supreme_private.list_invites li where li.list_id=p_list and li.expires_at<=now()-interval '7 days';
    if (select count(*) from supreme_private.list_invites li where li.list_id=p_list and li.created_at>now()-interval '24 hours')>=20 then
      raise program_limit_exceeded using message='Daily invite limit reached';
    end if;
    insert into supreme_private.list_invites(list_id,email,issued_by,allow_signup,bearer_link,share_role)
      values(p_list,null,actor,supreme_private.has_app_role(actor,true),true,p_role) returning * into i;
  end if;
  return jsonb_build_object('code',i.code,'expiresAt',i.expires_at,'mayOnboard',i.allow_signup and supreme_private.has_app_role(actor,true),'role',i.share_role);
end $$;
revoke all on function public.grocery_direct_share_link_for_role(uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.grocery_direct_share_link_for_role(uuid,boolean,text) to authenticated;

-- Older clients still create an editor link, never an owner link.
create or replace function public.grocery_direct_share_link(p_list uuid,p_create boolean)
returns jsonb language sql security definer set search_path=pg_catalog as $$
  select public.grocery_direct_share_link_for_role(p_list,p_create,'editor');
$$;

create or replace function public.grocery_accept_invite(p_code uuid)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); address text; target uuid; i supreme_private.list_invites%rowtype;
begin
  select lower(btrim(u.email)) into address from auth.users u where u.id=actor and u.email_confirmed_at is not null;
  if address is null then raise insufficient_privilege using message='Invitation not available for this account'; end if;
  select li.list_id into target from supreme_private.list_invites li where li.code=p_code;
  perform 1 from public.grocery_lists l where l.id=target for key share;
  if not found then raise insufficient_privilege using message='Invitation not available for this account'; end if;
  select * into i from supreme_private.list_invites li where li.code=p_code and li.list_id=target
    and li.revoked_at is null and li.expires_at>now()
    and ((li.accepted_at is null and ((li.bearer_link and li.email is null) or li.email=address)) or li.accepted_by=actor) for update;
  if not found or (i.accepted_at is null and not exists (select 1 from public.grocery_members m
    where m.list_id=target and m.user_id=i.issued_by and m.role in ('owner','editor'))) then
    raise insufficient_privilege using message='Invitation not available for this account';
  end if;
  if i.accepted_at is null then
    -- The link creator reopening their own link must not use it up.
    if i.bearer_link and i.issued_by=actor then return target; end if;
    insert into public.grocery_members(list_id,user_id,role) values(target,actor,i.share_role) on conflict do nothing;
    update supreme_private.list_invites set accepted_at=now(),accepted_by=actor,email=null where code=i.code;
  elsif not exists(select 1 from public.grocery_members m where m.list_id=target and m.user_id=actor) then
    raise insufficient_privilege using message='Invitation not available for this account';
  end if;
  return target;
end $$;

create or replace function public.grocery_prepare_share_signup(p_code uuid,p_email text)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare address text:=lower(btrim(p_email)); i supreme_private.list_invites%rowtype;
begin
  if address is null or char_length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    return false;
  end if;
  select * into i from supreme_private.list_invites li where li.code=p_code and li.bearer_link and li.allow_signup
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() for update;
  if not found or not supreme_private.has_app_role(i.issued_by,true)
    or not exists(select 1 from public.grocery_members m where m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor'))
    or not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit)
    or (i.email is not null and i.email<>address) then return false; end if;
  if i.email is null then update supreme_private.list_invites set email=address where code=i.code; end if;
  return true;
end $$;
create function supreme_private.issue_list_invite_for_role(p_list uuid, p_email text, p_existing_only boolean, p_role text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); email_key text := lower(btrim(p_email)); invite_code uuid; may_onboard boolean; existing_account boolean;
begin
  if p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value; end if;
  -- The same row lock serializes per-list invite limits and duplicate creation.
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where l.id = p_list and m.user_id = actor and m.role in ('owner','editor') for update of l;
  if not found then raise insufficient_privilege using message = 'List editor required'; end if;
  if email_key is null or char_length(email_key) > 254 or email_key !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise invalid_parameter_value using message = 'Invalid email';
  end if;
  select exists (select 1 from auth.users u
      where lower(btrim(u.email))=email_key and u.email_confirmed_at is not null) into existing_account;
  may_onboard := not p_existing_only and supreme_private.has_app_role(actor, true);
  if not existing_account and not may_onboard then
    raise insufficient_privilege using message = 'Invitation not available';
  end if;
  select i.code into invite_code from supreme_private.list_invites i
    where i.list_id = p_list and i.email = email_key and i.share_role=p_role and i.issued_by=actor and i.expires_at > now()
      and (existing_account or (i.allow_signup and i.issued_by = actor))
      and i.revoked_at is null and i.accepted_at is null order by i.created_at desc limit 1;
  if found then return invite_code; end if;
  -- Remove old invitation records on the next invite; accepted/cancelled addresses are already cleared.
  delete from supreme_private.list_invites i where i.list_id=p_list and i.expires_at <= now() - interval '7 days';
  if (select count(*) from supreme_private.list_invites i where i.list_id = p_list and i.created_at > now() - interval '24 hours') >= 20 then
    raise program_limit_exceeded using message = 'Daily invite limit reached';
  end if;
  insert into supreme_private.list_invites(list_id,email,issued_by,allow_signup,share_role) values (p_list,email_key,actor,may_onboard and not existing_account,p_role) returning code into invite_code;
  return invite_code;
end $$;
create or replace function public.grocery_move_bought_for(
  p_list uuid, p_operation_id uuid, p_name text, p_generation uuid,
  p_before text, p_before_generation uuid
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare snapshot jsonb := public.grocery_snapshot_for(p_list);
begin
  if snapshot is null or not exists (select 1 from public.grocery_members m where m.list_id=p_list and m.user_id=auth.uid() and m.role in ('owner','editor')) then raise insufficient_privilege using message = 'No grocery list membership'; end if;
  return jsonb_build_object('applied',false,'snapshot',snapshot);
end;
$$;

revoke all on function supreme_private.issue_list_invite_for_role(uuid,text,boolean,text) from public,anon,authenticated,supreme_api_gateway;

create or replace function supreme_private.issue_list_invite(p_list uuid,p_email text,p_existing_only boolean)
returns uuid language sql security definer set search_path=pg_catalog as $$
  select supreme_private.issue_list_invite_for_role(p_list,p_email,p_existing_only,'editor');
$$;

create function public.grocery_rename_list(p_list uuid,p_name text)
returns text language plpgsql security definer set search_path=pg_catalog as $$
declare clean_name text := btrim(p_name);
begin
  if clean_name is null or char_length(clean_name) not between 1 and 60 or clean_name ~ '[[:cntrl:]]' then
    raise invalid_parameter_value using message='Invalid list name';
  end if;
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=auth.uid() and m.role='owner' for update of l;
  if not found then raise insufficient_privilege using message='List owner required'; end if;
  update public.grocery_lists set name=clean_name where id=p_list;
  return clean_name;
end $$;
revoke all on function public.grocery_rename_list(uuid,text) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.grocery_rename_list(uuid,text) to authenticated;

create or replace function public.supreme_invite_signup_available(p_code uuid,p_app_only boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select case when p_app_only then exists (
      select 1 from supreme_private.app_invites a where a.code=p_code and a.consumed_at is null
        and a.expires_at>now() and supreme_private.has_app_role(a.issued_by,true))
    else exists (select 1 from supreme_private.list_invites i join public.grocery_members m
        on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
      where i.code=p_code and i.allow_signup and i.bearer_link and i.accepted_at is null
        and i.revoked_at is null and i.expires_at>now() and supreme_private.has_app_role(i.issued_by,true)) end;
$$;

create or replace function public.supreme_before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select case when event #>> '{user,app_metadata,provider}' = 'google'
    and exists (select 1 from supreme_private.account_capacity where singleton and registered<account_limit)
    and (exists (select 1 from supreme_private.list_invites i join public.grocery_members m
      on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
      where i.email=lower(btrim(event #>> '{user,email}')) and i.allow_signup and i.expires_at>now()
      and i.revoked_at is null and i.accepted_at is null and supreme_private.has_app_role(i.issued_by,true))
    or exists (select 1 from supreme_private.app_invites a where a.email=lower(btrim(event #>> '{user,email}'))
      and a.expires_at>now() and a.consumed_at is null and supreme_private.has_app_role(a.issued_by,true)))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

create or replace function public.grocery_revoke_invite(p_list uuid, p_code uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not exists (select 1 from public.grocery_members m where m.list_id=p_list and m.user_id=auth.uid() and m.role in ('owner','editor')) then
    raise insufficient_privilege using message = 'List editor required';
  end if;
  update supreme_private.list_invites set revoked_at=now(),email=null
    where list_id=p_list and code=p_code and accepted_at is null and revoked_at is null;
  return found;
end $$;

commit;
