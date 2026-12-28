begin;

-- Notes become first-class on creation and can be edited on their own.
-- The agent API can now add an item with a note in one call, and an edit may
-- name only the fields it changes: note alone, quantity with unit, or both.
-- The 160-character note limit, control-character rejection and every existing
-- permission scope stay exactly as they were. Human clients keep sending all
-- three fields and are unaffected.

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
    or (p_kind = 'add' and p_note is not null and (char_length(p_note) > 160 or p_note ~ '[[:cntrl:]]'))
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
        values (v_list, p_name, true, false, p_operation_id, 1, coalesce(p_note, ''), v_front_rank, null);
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

create or replace function supreme_gateway.request_items(p_token_hash bytea,p_list uuid,p_operations jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare credential supreme_private.api_credentials%rowtype; bucket timestamptz:=date_trunc('minute',now());
  op jsonb; kind text; hit_count integer; n integer; qty numeric; payload jsonb; result jsonb:='[]'; final_revision jsonb;
  seen uuid[]:='{}'; op_id uuid; item_name text; allowed text[];
  v_qty numeric; v_unit text; v_note text;
  uuid_format constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  bad_request constant jsonb:='{"status":400,"error":"invalid_request"}';
  denied constant jsonb:='{"status":403,"error":"permission_denied"}';
begin
  if p_token_hash is null or octet_length(p_token_hash)<>32 then return '{"status":401,"error":"invalid_token"}'; end if;
  select * into credential from supreme_private.api_credentials c where c.secret_hash=p_token_hash
    and c.revoked_at is null and c.expires_at>now() for share;
  if not found then return '{"status":401,"error":"invalid_token"}'; end if;
  if jsonb_typeof(p_operations) is distinct from 'array' or octet_length(p_operations::text)>8192 then return bad_request; end if;
  n:=jsonb_array_length(p_operations);
  if n<1 or n>16 then return bad_request; end if;
  -- Charge the batch by operation count against the same per-user rate bucket as v1.
  delete from supreme_private.api_owner_rate r where r.user_id=credential.user_id and r.minute<bucket-interval '2 minutes';
  insert into supreme_private.api_owner_rate as r(user_id,minute,used) values(credential.user_id,bucket,n)
    on conflict(user_id,minute) do update set used=r.used+n where r.used<=60-n returning used into hit_count;
  if hit_count is null then return '{"status":429","error":"rate_limited"}'; end if;
  perform 1 from public.grocery_members m where m.list_id=credential.list_id and m.user_id=credential.user_id for share;
  if not found or p_list is distinct from credential.list_id then return '{"status":404,"error":"list_unavailable"}'; end if;
  if credential.access_role<>'editor' or not exists (select 1 from public.grocery_members m where m.list_id=credential.list_id and m.user_id=credential.user_id and m.role in ('owner','editor')) then return denied; end if;
  -- Check every shape and permission before attempting any write.
  for op in select value from jsonb_array_elements(p_operations) loop
    if jsonb_typeof(op) is distinct from 'object' then return bad_request; end if;
    kind:=op->>'kind'; item_name:=op->>'name';
    if kind is null or kind not in ('add','buy','edit','edit_history','move','remove','undo','delete_history')
      or jsonb_typeof(op->'name') is distinct from 'string' or supreme_private.api_item_name(item_name) is distinct from true
      or coalesce((op->>'operationId') !~* uuid_format,true)
      or ((kind<>'add' or op?'generation') and coalesce((op->>'generation') !~* uuid_format,true)) then return bad_request; end if;
    op_id:=(op->>'operationId')::uuid;
    if op_id=any(seen) then return bad_request; end if;
    seen:=array_append(seen,op_id);
    allowed:=array['kind','name','operationId','generation'];
    if kind in ('edit','edit_history') then
      allowed:=allowed||array['quantity','unit','note','newName'];
      if op?'newName' and (jsonb_typeof(op->'newName') is distinct from 'string' or supreme_private.api_item_name(op->>'newName') is distinct from true) then return bad_request; end if;
      -- quantity and unit are one pair; note and newName stand alone. At least one field must be present.
      if (op?'quantity') is distinct from (op?'unit') then return bad_request; end if;
      if not (op?'quantity' or op?'note' or op?'newName') then return bad_request; end if;
      if op?'quantity' then
        if jsonb_typeof(op->'quantity') is distinct from 'number' or coalesce((op->>'unit') not in ('each','kg'),true) then return bad_request; end if;
        qty:=(op->>'quantity')::numeric;
        if qty>999 or ((op->>'unit')='each' and (qty<1 or trunc(qty)<>qty)) or ((op->>'unit')='kg' and (qty<.001 or round(qty,3)<>qty)) then return bad_request; end if;
      end if;
      if op?'note' and (jsonb_typeof(op->'note') is distinct from 'string' or length(op->>'note')>160 or (op->>'note') ~ '[[:cntrl:]]') then return bad_request; end if;
    elsif kind='add' then
      allowed:=allowed||array['note'];
      if op?'note' and (jsonb_typeof(op->'note') is distinct from 'string' or length(op->>'note')>160 or (op->>'note') ~ '[[:cntrl:]]') then return bad_request; end if;
    elsif kind='move' then
      allowed:=allowed||array['before','beforeGeneration'];
      if (op?'before') is distinct from (op?'beforeGeneration') then return bad_request; end if;
      if op?'before' and not (op->'before'='null'::jsonb and op->'beforeGeneration'='null'::jsonb) and (
        jsonb_typeof(op->'before') is distinct from 'string' or supreme_private.api_item_name(op->>'before') is distinct from true
        or coalesce((op->>'beforeGeneration') !~* uuid_format,true)) then return bad_request; end if;
    end if;
    if op-allowed<>'{}'::jsonb then return bad_request; end if;
    if (kind in ('add','buy') and not credential.can_write)
      or (kind in ('edit','edit_history','move','remove','undo') and not credential.can_manage)
      or (kind='delete_history' and not credential.can_delete_history) then return denied; end if;
  end loop;
  perform set_config('request.jwt.claim.sub',credential.user_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',credential.user_id)::text,true);
  begin
    -- One list lock for the entire batch; underlying UI function still checks membership and generations.
    perform 1 from public.grocery_lists l where l.id=credential.list_id for update;
    for op in select value from jsonb_array_elements(p_operations) loop
      kind:=op->>'kind'; item_name:=op->>'name'; op_id:=(op->>'operationId')::uuid;
      if kind='add' and not exists(select 1 from supreme_private.operation_receipts r where r.list_id=p_list and r.actor=credential.user_id and r.operation_id=op_id)
        and not (op?'generation') and not exists(select 1 from supreme_private.items i where i.list_id=p_list and i.name=item_name)
        and (select count(*) from supreme_private.items i where i.list_id=p_list)>=500 then
        raise sqlstate 'P5001';
      end if;
      -- An edit may name only the fields it changes. Fill the rest from the stored
      -- item, inside the list lock, so the UI write path still receives a full row.
      v_qty:=null; v_unit:=null; v_note:=null;
      if kind in ('edit','edit_history') then
        select i.quantity,i.unit,i.note into v_qty,v_unit,v_note
          from supreme_private.items i where i.list_id=p_list and i.name=item_name;
        v_qty:=coalesce((op->>'quantity')::numeric,v_qty,1);
        v_unit:=coalesce(op->>'unit',v_unit,'each');
        v_note:=coalesce(op->>'note',v_note,'');
      else
        v_qty:=(op->>'quantity')::numeric;
        v_unit:=coalesce(op->>'unit','each');
        v_note:=op->>'note';
      end if;
      payload:=supreme_private.apply_list(p_list,op_id,kind,item_name,(op->>'generation')::uuid,
        v_qty,v_note,op->>'newName',v_unit,op->>'before',(op->>'beforeGeneration')::uuid);
      final_revision:=payload#>'{snapshot,revision}';
      result:=result||jsonb_build_array(jsonb_build_object('operationId',op_id,'applied',payload->'applied'));
    end loop;
  exception when insufficient_privilege then return denied;
    when invalid_parameter_value then return bad_request;
    when sqlstate 'P5001' then return '{"status":409,"error":"item_limit"}';
  end;
  return jsonb_build_object('status',200,'data',jsonb_build_object('results',result,'revision',final_revision));
end $$;

revoke all on function supreme_gateway.request_items(bytea,uuid,jsonb) from public,anon,authenticated,supreme_api_gateway;
grant execute on function supreme_gateway.request_items(bytea,uuid,jsonb) to supreme_api_gateway;

commit;
