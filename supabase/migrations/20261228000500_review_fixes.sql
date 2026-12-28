begin;

-- Review fixes, December 2026.
--
-- 1. A key rotation is not a new connection: the credential being replaced does
--    not count against the five-connection limit, so a person at the limit can
--    still refresh.
-- 2. Replaying a used authorization code revokes only the connection that code
--    created, and only after the caller proves it holds the code verifier.
-- 3. A refused bought replacement records a receipt, so a later retry cannot
--    wake up and apply it.
-- 4. Owners can see the people on a list, change their role and remove them.

alter table supreme_private.mcp_tokens
  add column code_hash bytea check (code_hash is null or octet_length(code_hash)=32);

drop function public.supreme_create_api_token(uuid,text,boolean,boolean);
create function public.supreme_create_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean,p_replacing uuid default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid:=auth.uid(); member_role text; token text; token_id uuid; expires timestamptz; label text:=btrim(p_label);
begin
  if label is null or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]'
    or p_write is null or p_share is null then raise invalid_parameter_value; end if;
  select m.role into member_role from public.grocery_members m where m.list_id=p_list and m.user_id=actor for share;
  if not found or (p_share and member_role<>'owner') then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,27006));
  delete from supreme_private.api_credentials c where c.user_id=actor and c.id is distinct from p_replacing
    and (c.expires_at<=now() or c.revoked_at is not null);
  if (select count(*) from supreme_private.api_credentials c
      where c.user_id=actor and c.id is distinct from p_replacing)>=5 then raise program_limit_exceeded; end if;
  token:='sup_v1_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.api_credentials(user_id,list_id,label,secret_hash,can_write,can_share)
    values(actor,p_list,label,sha256(convert_to(token,'UTF8')),p_write,p_share) returning id,expires_at into token_id,expires;
  return jsonb_build_object('id',token_id,'token',token,'expiresAt',expires);
end $$;
revoke all on function public.supreme_create_api_token(uuid,text,boolean,boolean,uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.supreme_create_api_token(uuid,text,boolean,boolean,uuid) to authenticated;

drop function public.supreme_create_scoped_api_token(uuid,text,boolean,boolean,boolean,boolean);
create or replace function public.supreme_create_scoped_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean,p_manage boolean,p_delete_history boolean,p_replacing uuid default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare minted jsonb;
begin
  if p_manage is null or p_delete_history is null then raise invalid_parameter_value; end if;
  minted:=public.supreme_create_api_token(p_list,p_label,p_write,p_share,p_replacing);
  update supreme_private.api_credentials c set can_manage=p_manage,can_delete_history=p_delete_history
    where c.id=(minted->>'id')::uuid and c.user_id=auth.uid();
  return minted;
end $$;
revoke all on function public.supreme_create_scoped_api_token(uuid,text,boolean,boolean,boolean,boolean,uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.supreme_create_scoped_api_token(uuid,text,boolean,boolean,boolean,boolean,uuid) to authenticated;

create or replace function supreme_gateway.mcp_exchange(p_code text,p_verifier text,p_client uuid,p_redirect text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare row_code supreme_private.mcp_codes%rowtype; minted jsonb; token text; refresh text; hash bytea; dead uuid; challenge text;
  bad constant jsonb:='{"status":400,"error":"invalid_grant"}';
begin
  if p_code is null or p_verifier is null or char_length(p_verifier) not between 43 and 128 or p_verifier !~ '^[A-Za-z0-9_-]+$' then return bad; end if;
  select * into row_code from supreme_private.mcp_codes c where c.code_hash=sha256(convert_to(p_code,'UTF8')) for update;
  if not found then return bad; end if;
  if row_code.expires_at<=now()
    or row_code.client_id is distinct from p_client or row_code.redirect_uri is distinct from p_redirect then return bad; end if;
  challenge:=replace(replace(rtrim(encode(sha256(convert_to(p_verifier,'UTF8')),'base64'),'='),'+','-'),'/','_');
  if challenge is distinct from row_code.code_challenge then return bad; end if;
  -- The caller proved it holds the code and its verifier. A used code means the
  -- connection it created may be in someone else's hands, so that connection
  -- alone is revoked: never another connection of the same person.
  if row_code.used_at is not null then
    for dead in select t.credential_id from supreme_private.mcp_tokens t where t.code_hash=row_code.code_hash loop
      update supreme_private.api_credentials c set revoked_at=now() where c.id=dead and c.revoked_at is null;
    end loop;
    delete from supreme_private.mcp_tokens t where t.code_hash=row_code.code_hash;
    return bad;
  end if;
  perform set_config('request.jwt.claim.sub',row_code.user_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',row_code.user_id)::text,true);
  begin
    minted:=public.supreme_create_scoped_api_token(row_code.list_id,left('MCP '||(select c.client_name from supreme_private.mcp_clients c where c.client_id=row_code.client_id),60),
      row_code.access_role='editor',false,row_code.access_role='editor',false);
  exception when program_limit_exceeded then return '{"status":409,"error":"connection_limit"}';
    when insufficient_privilege then return '{"status":403,"error":"permission_denied"}';
  end;
  token:=minted->>'token';
  refresh:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  hash:=sha256(convert_to(token,'UTF8'));
  insert into supreme_private.mcp_tokens(token_hash,refresh_hash,client_id,user_id,list_id,credential_id,access_role,expires_at,refresh_expires_at,code_hash)
    values(hash,sha256(convert_to(refresh,'UTF8')),row_code.client_id,row_code.user_id,row_code.list_id,(minted->>'id')::uuid,row_code.access_role,
      (minted->>'expiresAt')::timestamptz,now()+interval '30 days',row_code.code_hash);
  update supreme_private.mcp_codes c set used_at=now() where c.code_hash=row_code.code_hash;
  update supreme_private.mcp_clients c set last_used_at=now() where c.client_id=row_code.client_id;
  -- Agent keys are perpetual until revoked, so there is often no expiry to report.
  return jsonb_build_object('status',200,'data',jsonb_build_object('access_token',token,'token_type','Bearer',
    'refresh_token',refresh,'list_id',row_code.list_id,'role',row_code.access_role) || case
      when (minted->>'expiresAt')::timestamptz='infinity' then '{}'::jsonb
      else jsonb_build_object('expires_in',greatest(1,floor(extract(epoch from ((minted->>'expiresAt')::timestamptz-now())))::integer)) end);
end $$;
revoke all on function supreme_gateway.mcp_exchange(text,text,uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.mcp_exchange(text,text,uuid,text) to supreme_api_gateway;

create or replace function supreme_gateway.mcp_refresh(p_refresh text,p_client uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare row_token supreme_private.mcp_tokens%rowtype; minted jsonb; token text; refresh text; revoked timestamptz;
  bad constant jsonb:='{"status":400,"error":"invalid_grant"}';
begin
  if p_refresh is null or p_refresh !~ '^[0-9a-f]{64}$' then return bad; end if;
  select * into row_token from supreme_private.mcp_tokens t where t.refresh_hash=sha256(convert_to(p_refresh,'UTF8')) for update;
  if not found or row_token.client_id is distinct from p_client or row_token.refresh_expires_at<=now() then return bad; end if;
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
  update supreme_private.mcp_tokens t set token_hash=sha256(convert_to(token,'UTF8')),refresh_hash=sha256(convert_to(refresh,'UTF8')),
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

-- A refused bought replacement is a final answer. Without a receipt a retry
-- could match a later change and delete the wrong row.
create or replace function public.grocery_replace_bought_for(
  p_list uuid,
  p_operation_id uuid,
  p_kind text,
  p_name text,
  p_generation uuid,
  p_quantity numeric,
  p_note text,
  p_new_name text,
  p_unit text,
  p_bought_generation uuid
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
    insert into supreme_private.operation_receipts(list_id,actor,operation_id,applied)
      values(v_list,v_actor,p_operation_id,false) on conflict do nothing;
    return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(v_list));
  end if;
  delete from supreme_private.items i where i.list_id=v_list and i.name=p_new_name
    and i.generation=p_bought_generation and not i.active and i.last_bought is not null;
  if not found then
    insert into supreme_private.operation_receipts(list_id,actor,operation_id,applied)
      values(v_list,v_actor,p_operation_id,false) on conflict do nothing;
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

-- Members, for the owner. Everyone else keeps seeing only their own links and
-- connections, which is what the share popup showed until now.
create or replace function public.grocery_share_controls(p_list uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); viewer text; owns boolean;
begin
  select m.role into viewer from public.grocery_members m where m.list_id=p_list and m.user_id=actor;
  if viewer is null or viewer not in ('owner','editor') then raise insufficient_privilege; end if;
  owns:=viewer='owner';
  return jsonb_build_object(
    'canManageMembers',owns,
    'pending',coalesce((select jsonb_agg(jsonb_build_object(
      'id',i.share_handle,'role',i.share_role,'expiresAt',i.expires_at,'reserved',i.email is not null) order by i.created_at desc)
      from supreme_private.list_invites i where i.issued_by=actor and i.list_id=p_list and i.agent_redeemable
        and i.revoked_at is null and i.accepted_at is null and i.expires_at>now()),'[]'),
    'agents',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'role',a.access_role,'label',a.label,'createdAt',a.created_at,
      'fromShare',a.from_share,'limited',a.access_role='editor' and not a.can_export) order by a.created_at desc)
      from supreme_private.api_credentials a where a.user_id=actor and a.list_id=p_list and a.parent_id is null
        and a.revoked_at is null and a.expires_at>now()),'[]'),
    'members',case when owns then coalesce((select jsonb_agg(jsonb_build_object(
      'id',u.id,'role',m.role,'name',coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),nullif(btrim(u.raw_user_meta_data->>'name'),''),''),
      'email',coalesce(u.email,'')) order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, coalesce(u.email,''))
      from public.grocery_members m join auth.users u on u.id=m.user_id where m.list_id=p_list),'[]') else '[]'::jsonb end);
end $$;
revoke all on function public.grocery_share_controls(uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.grocery_share_controls(uuid) to authenticated;

create function public.grocery_set_member_role(p_list uuid,p_user uuid,p_role text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); v_role text; v_changed integer;
begin
  if p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value using message='Invalid role'; end if;
  if p_user is null then raise invalid_parameter_value using message='Invalid member'; end if;
  perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role='owner' for update;
  if not found then raise insufficient_privilege using message='Owner required'; end if;
  select m.role into v_role from public.grocery_members m where m.list_id=p_list and m.user_id=p_user for update;
  if v_role is null then return false; end if;
  -- An owner's own role is not something this call changes: a list always keeps
  -- at least one owner, and the owner cannot demote themselves by accident.
  if v_role='owner' then raise insufficient_privilege using message='Owner role is fixed'; end if;
  update public.grocery_members m set role=p_role where m.list_id=p_list and m.user_id=p_user and m.role<>p_role;
  get diagnostics v_changed = row_count;
  return v_changed>0;
end $$;
revoke all on function public.grocery_set_member_role(uuid,uuid,text) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.grocery_set_member_role(uuid,uuid,text) to authenticated;

create function public.grocery_remove_member(p_list uuid,p_user uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); v_role text; v_changed integer;
begin
  if p_user is null then raise invalid_parameter_value using message='Invalid member'; end if;
  perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role='owner' for update;
  if not found then raise insufficient_privilege using message='Owner required'; end if;
  select m.role into v_role from public.grocery_members m where m.list_id=p_list and m.user_id=p_user for update;
  if v_role is null then return false; end if;
  if v_role='owner' then raise insufficient_privilege using message='Owner cannot be removed'; end if;
  delete from public.grocery_members m where m.list_id=p_list and m.user_id=p_user;
  get diagnostics v_changed = row_count;
  -- A removed person's agent keys stop working with the membership check, and
  -- revoking them here keeps the share popup honest about what is connected.
  update supreme_private.api_credentials c set revoked_at=now()
    where c.list_id=p_list and c.user_id=p_user and c.revoked_at is null;
  return v_changed>0;
end $$;
revoke all on function public.grocery_remove_member(uuid,uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.grocery_remove_member(uuid,uuid) to authenticated;

commit;
