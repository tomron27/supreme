begin;

-- A cheap per-caller budget for the endpoints that open a database transaction.
-- The bucket is the minute and the key is a hash of the caller's address, so no
-- address is stored and one noisy caller cannot lock everyone else out.
create table supreme_private.oauth_rate (
  bucket timestamptz not null,
  caller bytea not null check (octet_length(caller)=32),
  used integer not null check (used>0),
  primary key (bucket,caller)
);
alter table supreme_private.oauth_rate enable row level security;
revoke all on supreme_private.oauth_rate from public,anon,authenticated,supreme_api_gateway;

create function supreme_gateway.oauth_rate_hit(p_caller bytea,p_limit integer)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare minute timestamptz:=date_trunc('minute',now()); used integer;
begin
  if p_caller is null or octet_length(p_caller)<>32 or p_limit is null or p_limit<1 then return false; end if;
  delete from supreme_private.oauth_rate r where r.bucket<minute-interval '2 minutes';
  insert into supreme_private.oauth_rate as r(bucket,caller,used) values(minute,p_caller,1)
    on conflict(bucket,caller) do update set used=r.used+1 where r.used<p_limit returning r.used into used;
  return used is not null;
end $$;
revoke all on function supreme_gateway.oauth_rate_hit(bytea,integer) from public,anon,authenticated;
grant execute on function supreme_gateway.oauth_rate_hit(bytea,integer) to supreme_api_gateway;

-- Replaying a code that was already exchanged is treated as a stolen code: the
-- connection that code created is revoked, so a thief gains nothing and the
-- client has to start again.
create or replace function supreme_gateway.mcp_exchange(p_code text,p_verifier text,p_client uuid,p_redirect text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare row_code supreme_private.mcp_codes%rowtype; minted jsonb; token text; refresh text; hash bytea; dead uuid;
  bad constant jsonb:='{"status":400,"error":"invalid_grant"}';
begin
  if p_code is null or p_verifier is null or char_length(p_verifier) not between 43 and 128 or p_verifier !~ '^[A-Za-z0-9_-]+$' then return bad; end if;
  select * into row_code from supreme_private.mcp_codes c where c.code_hash=sha256(convert_to(p_code,'UTF8')) for update;
  if not found then return bad; end if;
  if row_code.used_at is not null then
    for dead in select t.credential_id from supreme_private.mcp_tokens t
      where t.client_id=row_code.client_id and t.user_id=row_code.user_id and t.list_id=row_code.list_id loop
      update supreme_private.api_credentials c set revoked_at=now() where c.id=dead and c.revoked_at is null;
    end loop;
    delete from supreme_private.mcp_tokens t
      where t.client_id=row_code.client_id and t.user_id=row_code.user_id and t.list_id=row_code.list_id;
    return bad;
  end if;
  if row_code.expires_at<=now()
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
  return jsonb_build_object('status',200,'data',jsonb_build_object('access_token',token,'token_type','Bearer',
    'refresh_token',refresh,'list_id',row_code.list_id,'role',row_code.access_role) || case
      when (minted->>'expiresAt')::timestamptz='infinity' then '{}'::jsonb
      else jsonb_build_object('expires_in',greatest(1,floor(extract(epoch from ((minted->>'expiresAt')::timestamptz-now())))::integer)) end);
end $$;
revoke all on function supreme_gateway.mcp_exchange(text,text,uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.mcp_exchange(text,text,uuid,text) to supreme_api_gateway;

commit;
