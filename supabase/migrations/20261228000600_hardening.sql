begin;

-- Hardening from the outside review, December 2026.

-- Receipts remember what they answered, and stop growing forever.
alter table supreme_private.operation_receipts
  add column created_at timestamptz not null default now(),
  add column payload_hash bytea check (payload_hash is null or octet_length(payload_hash)=32);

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
  v_payload bytea;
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
    or p_name ~ U&'[\202A-\202E\2066-\2069\200E\200F]'
    or (p_kind <> 'add' and p_generation is null)
    or (p_kind = 'add' and p_note is not null and (char_length(p_note) > 160 or p_note ~ '[[:cntrl:]]'))
    or (p_kind in ('edit', 'edit_history') and (
      p_unit is null or p_unit not in ('each', 'kg') or p_quantity is null or p_quantity > 999
      or (p_unit = 'each' and (p_quantity < 1 or trunc(p_quantity) <> p_quantity))
      or (p_unit = 'kg' and (p_quantity < .001 or round(p_quantity, 3) <> p_quantity))
      or p_note is null or char_length(p_note) > 160
      or char_length(v_target) not between 1 and 80 or v_target is not nfc normalized
      or v_target <> btrim(v_target, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
      or v_target ~ U&'[\202A-\202E\2066-\2069\200E\200F]'
    )) then
    raise invalid_parameter_value using message = 'Invalid grocery operation';
  end if;
  v_payload := sha256(convert_to(concat_ws('|', p_kind, p_name, coalesce(p_new_name, ''),
    coalesce(p_generation::text, ''), coalesce(p_quantity::text, ''), coalesce(p_note, ''),
    coalesce(p_unit, ''), coalesce(p_before, ''), coalesce(p_before_generation::text, '')), 'UTF8'));
  delete from supreme_private.operation_receipts r
    where r.list_id = v_list and r.created_at < now() - interval '90 days';
  insert into supreme_private.operation_receipts (list_id, actor, operation_id, payload_hash)
    values (v_list, v_actor, p_operation_id, v_payload)
    on conflict do nothing;
  if not found then
    select r.applied into v_applied from supreme_private.operation_receipts r
      where r.list_id = v_list and r.actor = v_actor and r.operation_id = p_operation_id
        and (r.payload_hash is null or r.payload_hash = v_payload);
    if not found then
      raise invalid_parameter_value using message = 'Operation id reused with different content';
    end if;
    return jsonb_build_object('applied', v_applied, 'snapshot', supreme_private.read_list(v_list));
  end if;

  select * into v_item from supreme_private.items i where i.list_id = v_list and i.name = p_name;
  v_exists := found;
  if p_kind = 'add' then
    select coalesce(max(i.active_rank), 0) + 1 into v_front_rank from supreme_private.items i where i.list_id=v_list;
    if not v_exists and p_generation is null then
      if (select count(*) from supreme_private.items i where i.list_id = v_list) >= 500 then
        raise program_limit_exceeded using message = 'List item limit reached';
      end if;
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

-- Refresh tokens: a reused one means the connection is in two hands, and every
-- connection has an absolute life so a leaked one cannot rotate forever.
alter table supreme_private.mcp_tokens
  add column connection_id uuid not null default gen_random_uuid(),
  add column first_issued_at timestamptz not null default now();
create index mcp_tokens_connection on supreme_private.mcp_tokens(connection_id);

-- Every refresh token a connection has ever rotated out. Presenting one of them
-- means the connection is in two hands.
create table supreme_private.mcp_refresh_history (
  refresh_hash bytea primary key check (octet_length(refresh_hash)=32),
  connection_id uuid not null,
  created_at timestamptz not null default now()
);
alter table supreme_private.mcp_refresh_history enable row level security;
revoke all on supreme_private.mcp_refresh_history from public,anon,authenticated,supreme_api_gateway;

create or replace function supreme_gateway.mcp_refresh(p_refresh text,p_client uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare row_token supreme_private.mcp_tokens%rowtype; stale_connection uuid; stale_token bytea;
  minted jsonb; token text; refresh text; revoked timestamptz; presented bytea;
  bad constant jsonb:='{"status":400,"error":"invalid_grant"}';
begin
  if p_refresh is null or p_refresh !~ '^[0-9a-f]{64}$' then return bad; end if;
  presented:=sha256(convert_to(p_refresh,'UTF8'));
  -- A hash this connection already rotated out is a reuse: it is in two hands,
  -- so it ends here for both of them.
  select h.connection_id into stale_connection from supreme_private.mcp_refresh_history h where h.refresh_hash=presented;
  if stale_connection is not null then
    select t.token_hash into stale_token from supreme_private.mcp_tokens t where t.connection_id=stale_connection for update;
    if stale_token is not null then
      update supreme_private.api_credentials c set revoked_at=now()
        where c.id=(select t.credential_id from supreme_private.mcp_tokens t where t.token_hash=stale_token) and c.revoked_at is null;
      delete from supreme_private.mcp_tokens t where t.token_hash=stale_token;
    end if;
    delete from supreme_private.mcp_refresh_history h where h.connection_id=stale_connection;
    return bad;
  end if;
  select * into row_token from supreme_private.mcp_tokens t where t.refresh_hash=presented for update;
  if not found or row_token.client_id is distinct from p_client or row_token.refresh_expires_at<=now() then return bad; end if;
  if row_token.first_issued_at < now()-interval '180 days' then
    delete from supreme_private.mcp_tokens t where t.refresh_hash=row_token.refresh_hash;
    return bad;
  end if;
  select c.revoked_at into revoked from supreme_private.api_credentials c where c.id=row_token.credential_id;
  -- Revoking the key in the share popup ends the connection for good: the
  -- refresh token must not be able to mint a replacement key afterwards.
  if revoked is not null then
    delete from supreme_private.mcp_tokens t where t.refresh_hash=row_token.refresh_hash;
    return bad;
  end if;
  perform set_config('request.jwt.claim.sub',row_token.user_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',row_token.user_id)::text,true);
  begin
    -- The credential being rotated does not count against the connection limit.
    minted:=public.supreme_create_scoped_api_token(row_token.list_id,left('MCP '||(select c.client_name from supreme_private.mcp_clients c where c.client_id=row_token.client_id),60),
      row_token.access_role='editor',false,row_token.access_role='editor',false,row_token.credential_id);
  exception when program_limit_exceeded then return '{"status":409,"error":"connection_limit"}';
    when insufficient_privilege then return '{"status":403,"error":"permission_denied"}';
  end;
  token:=minted->>'token';
  refresh:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.mcp_refresh_history(refresh_hash,connection_id)
    values(row_token.refresh_hash,row_token.connection_id) on conflict do nothing;
  delete from supreme_private.mcp_refresh_history h where h.created_at<now()-interval '30 days';
  update supreme_private.mcp_tokens t set token_hash=sha256(convert_to(token,'UTF8')),
    refresh_hash=sha256(convert_to(refresh,'UTF8')),
    credential_id=(minted->>'id')::uuid,expires_at=(minted->>'expiresAt')::timestamptz,refresh_expires_at=now()+interval '30 days'
    where t.refresh_hash=row_token.refresh_hash;
  -- Revoke the previous key only after the connection row points at its
  -- replacement: deleting the old credential cascades, and doing it first would
  -- take the rotated refresh token down with it.
  update supreme_private.api_credentials c set revoked_at=now() where c.id=row_token.credential_id and c.revoked_at is null;
  return jsonb_build_object('status',200,'data',jsonb_build_object('access_token',token,'token_type','Bearer',
    'refresh_token',refresh,'list_id',row_token.list_id,'role',row_token.access_role) || case
      when (minted->>'expiresAt')::timestamptz='infinity' then '{}'::jsonb
      else jsonb_build_object('expires_in',greatest(1,floor(extract(epoch from ((minted->>'expiresAt')::timestamptz-now())))::integer)) end);
end $$;
revoke all on function supreme_gateway.mcp_refresh(text,uuid) from public,anon,authenticated;
grant execute on function supreme_gateway.mcp_refresh(text,uuid) to supreme_api_gateway;

-- The scope flags a key can carry are decided by the caller's role, not by the
-- arguments: only an owner may hand out management or history deletion.
create or replace function public.supreme_create_scoped_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean,p_manage boolean,p_delete_history boolean,p_replacing uuid default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare minted jsonb; v_role text;
begin
  if p_manage is null or p_delete_history is null then raise invalid_parameter_value; end if;
  select m.role into v_role from public.grocery_members m where m.list_id=p_list and m.user_id=auth.uid();
  if v_role is null or v_role not in ('owner','editor') then raise insufficient_privilege using message='List membership required'; end if;
  if (p_manage or p_delete_history) and v_role<>'owner' then
    raise insufficient_privilege using message='Only the owner grants management scopes';
  end if;
  minted:=public.supreme_create_api_token(p_list,p_label,p_write,p_share,p_replacing);
  update supreme_private.api_credentials c set can_manage=p_manage,can_delete_history=p_delete_history
    where c.id=(minted->>'id')::uuid and c.user_id=auth.uid();
  return minted;
end $$;

-- Rate limiting counts per endpoint as well as per caller, so a chatty client
-- lookup cannot spend the token exchange's budget.
alter table supreme_private.oauth_rate drop constraint oauth_rate_pkey;
alter table supreme_private.oauth_rate add column scope text not null default 'default' check (char_length(scope) between 1 and 20);
alter table supreme_private.oauth_rate add primary key (bucket,caller,scope);
drop function supreme_gateway.oauth_rate_hit(bytea,integer);

create function supreme_gateway.oauth_rate_hit(p_caller bytea,p_scope text,p_limit integer)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare minute timestamptz:=date_trunc('minute',now()); used integer;
begin
  if p_caller is null or octet_length(p_caller)<>32 or p_limit is null or p_limit<1
    or p_scope is null or char_length(p_scope) not between 1 and 20 then return false; end if;
  delete from supreme_private.oauth_rate r where r.bucket<minute-interval '2 minutes';
  insert into supreme_private.oauth_rate as r(bucket,caller,scope,used) values(minute,p_caller,p_scope,1)
    on conflict(bucket,caller,scope) do update set used=r.used+1 where r.used<p_limit returning r.used into used;
  return used is not null;
end $$;
revoke all on function supreme_gateway.oauth_rate_hit(bytea,text,integer) from public,anon,authenticated;
grant execute on function supreme_gateway.oauth_rate_hit(bytea,text,integer) to supreme_api_gateway;

commit;
