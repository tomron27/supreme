-- The server already verifies the Google identity before it gets here. Give
-- its existing restricted login one fixed dispatch function, no table access.
create function supreme_gateway.bind_verified_google_invite(p_kind text,p_code uuid,p_verified_email text)
returns boolean language sql volatile security definer set search_path=pg_catalog as $$
  select case p_kind
    when 'app' then public.supreme_prepare_app_signup(p_code,p_verified_email)
    when 'list' then public.grocery_prepare_share_signup(p_code,p_verified_email)
    else false
  end;
$$;
revoke all on function supreme_gateway.bind_verified_google_invite(text,uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.bind_verified_google_invite(text,uuid,text) to supreme_api_gateway;
