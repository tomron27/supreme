begin;

-- A connection lives for a year. A person who connects an agent once should not
-- have to approve it again within the same year, and existing connections get
-- the same life from the moment this runs.
update supreme_private.mcp_tokens t set first_issued_at = least(t.first_issued_at, now())
  where t.first_issued_at > now();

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
  if row_token.first_issued_at < now()-interval '1 year' then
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

commit;
