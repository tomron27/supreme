begin;

-- OAuth 2.1 for MCP clients. The flow only bootstraps the same per-list
-- credential the app already issues: approving a connection mints one scoped,
-- expiring, revocable key, and the share popup keeps managing it afterwards.
create table supreme_private.mcp_clients (
  client_id uuid primary key default gen_random_uuid(),
  client_name text not null check (char_length(client_name) between 1 and 120 and client_name !~ '[[:cntrl:]]'),
  redirect_uris text[] not null check (array_length(redirect_uris,1) between 1 and 5),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table supreme_private.mcp_clients enable row level security;
revoke all on supreme_private.mcp_clients from public,anon,authenticated,supreme_api_gateway;

create table supreme_private.mcp_codes (
  code_hash bytea primary key check (octet_length(code_hash)=32),
  client_id uuid not null references supreme_private.mcp_clients(client_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  access_role text not null check (access_role in ('editor','reader')),
  redirect_uri text not null,
  code_challenge text not null,
  resource text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
alter table supreme_private.mcp_codes enable row level security;
revoke all on supreme_private.mcp_codes from public,anon,authenticated,supreme_api_gateway;

create table supreme_private.mcp_tokens (
  token_hash bytea primary key check (octet_length(token_hash)=32),
  refresh_hash bytea not null unique check (octet_length(refresh_hash)=32),
  client_id uuid not null references supreme_private.mcp_clients(client_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  credential_id uuid not null references supreme_private.api_credentials(id) on delete cascade,
  access_role text not null check (access_role in ('editor','reader')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  refresh_expires_at timestamptz not null
);
alter table supreme_private.mcp_tokens enable row level security;
revoke all on supreme_private.mcp_tokens from public,anon,authenticated,supreme_api_gateway;

create function supreme_gateway.mcp_register_client(p_name text,p_redirect_uris jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare name text:=btrim(coalesce(p_name,'')); uris text[]; uri text; id uuid; recent integer;
begin
  if jsonb_typeof(p_redirect_uris) is distinct from 'array' or jsonb_array_length(p_redirect_uris) not between 1 and 5 then
    return '{"status":400,"error":"invalid_request"}';
  end if;
  if char_length(name) not between 1 and 120 or name ~ '[[:cntrl:]]' then name:='MCP client'; end if;
  select array_agg(value) into uris from jsonb_array_elements_text(p_redirect_uris);
  foreach uri in array uris loop
    if uri is null or char_length(uri)>512 or uri ~ '[[:cntrl:][:space:]]'
      or uri !~* '^(https://|http://(127\.0\.0\.1|localhost)(:|/|$))' then
      return '{"status":400,"error":"invalid_redirect_uri"}';
    end if;
  end loop;
  delete from supreme_private.mcp_clients c where c.created_at<now()-interval '90 days' and c.last_used_at is null;
  select count(*) into recent from supreme_private.mcp_clients c where c.created_at>now()-interval '1 hour';
  if recent>=60 or (select count(*) from supreme_private.mcp_clients)>=2000 then return '{"status":429,"error":"rate_limited"}'; end if;
  insert into supreme_private.mcp_clients(client_name,redirect_uris) values(name,uris) returning client_id into id;
  return jsonb_build_object('status',200,'client_id',id,'client_name',name,'redirect_uris',to_jsonb(uris),'token_endpoint_auth_method','none',
    'grant_types',jsonb_build_array('authorization_code','refresh_token'),'response_types',jsonb_build_array('code'));
end $$;
revoke all on function supreme_gateway.mcp_register_client(text,jsonb) from public,anon,authenticated;
grant execute on function supreme_gateway.mcp_register_client(text,jsonb) to supreme_api_gateway;

create function public.supreme_mcp_approve(p_client uuid,p_redirect text,p_list uuid,p_role text,p_challenge text,p_resource text default null)
returns text language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); code text; member_role text;
begin
  if actor is null then raise insufficient_privilege; end if;
  if p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value using message='Invalid role'; end if;
  if p_challenge is null or p_challenge !~ '^[A-Za-z0-9_-]{43,128}$' then raise invalid_parameter_value using message='Invalid code challenge'; end if;
  if p_resource is not null and (char_length(p_resource)>200 or p_resource ~ '[[:cntrl:][:space:]]') then raise invalid_parameter_value using message='Invalid resource'; end if;
  if not exists (select 1 from supreme_private.mcp_clients c where c.client_id=p_client and p_redirect=any(c.redirect_uris)) then
    raise insufficient_privilege using message='Unknown client';
  end if;
  select m.role into member_role from public.grocery_members m where m.list_id=p_list and m.user_id=actor for share;
  if member_role is null or member_role not in ('owner','editor') then raise insufficient_privilege using message='List editor required'; end if;
  delete from supreme_private.mcp_codes c where c.expires_at<now()-interval '1 hour';
  code:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.mcp_codes(code_hash,client_id,user_id,list_id,access_role,redirect_uri,code_challenge,resource,expires_at)
    values(sha256(convert_to(code,'UTF8')),p_client,actor,p_list,p_role,p_redirect,p_challenge,p_resource,now()+interval '10 minutes');
  return code;
end $$;
revoke all on function public.supreme_mcp_approve(uuid,text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.supreme_mcp_approve(uuid,text,uuid,text,text,text) to authenticated;

create function supreme_gateway.mcp_exchange(p_code text,p_verifier text,p_client uuid,p_redirect text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare row_code supreme_private.mcp_codes%rowtype; minted jsonb; token text; refresh text; hash bytea;
  bad constant jsonb:='{"status":400,"error":"invalid_grant"}';
begin
  if p_code is null or p_verifier is null or char_length(p_verifier) not between 43 and 128 or p_verifier !~ '^[A-Za-z0-9_-]+$' then return bad; end if;
  select * into row_code from supreme_private.mcp_codes c where c.code_hash=sha256(convert_to(p_code,'UTF8')) for update;
  if not found or row_code.used_at is not null or row_code.expires_at<=now()
    or row_code.client_id is distinct from p_client or row_code.redirect_uri is distinct from p_redirect then return bad; end if;
  if replace(replace(rtrim(encode(sha256(convert_to(p_verifier,'UTF8')),'base64'),'='),'+','-'),'/','_') <> row_code.code_challenge then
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
  insert into supreme_private.mcp_tokens(token_hash,refresh_hash,client_id,user_id,list_id,credential_id,access_role,expires_at,refresh_expires_at)
    values(hash,sha256(convert_to(refresh,'UTF8')),row_code.client_id,row_code.user_id,row_code.list_id,(minted->>'id')::uuid,row_code.access_role,
      (minted->>'expiresAt')::timestamptz,now()+interval '30 days');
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

create function supreme_gateway.mcp_refresh(p_refresh text,p_client uuid)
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
    minted:=public.supreme_create_scoped_api_token(row_token.list_id,left('MCP '||(select c.client_name from supreme_private.mcp_clients c where c.client_id=row_token.client_id),60),
      row_token.access_role='editor',false,row_token.access_role='editor',false);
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

create function supreme_gateway.mcp_client_info(p_client uuid,p_redirect text)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select jsonb_build_object('client_name',c.client_name) from supreme_private.mcp_clients c
  where c.client_id=p_client and p_redirect=any(c.redirect_uris)
$$;
revoke all on function supreme_gateway.mcp_client_info(uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.mcp_client_info(uuid,text) to supreme_api_gateway;

commit;
