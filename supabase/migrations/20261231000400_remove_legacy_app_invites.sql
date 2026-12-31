begin;

-- Tom, 31 Dec 2026: the settings invite replaced the old email-bound app
-- invites, and no legacy link is live (six ever issued, all consumed or
-- expired). Remove that path and its supporting code.
create or replace function public.supreme_invite_signup_available(p_code uuid,p_app_only boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select case when p_app_only then exists (
      select 1 from supreme_private.friend_invites i
      where i.code=p_code and i.used_at is null and i.expires_at>now()
        and supreme_private.may_invite_more(i.issuer))
    else exists (select 1 from supreme_private.list_invites i join public.grocery_members m
        on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
      where i.code=p_code and i.allow_signup and i.bearer_link and i.accepted_at is null
        and i.revoked_at is null and i.expires_at>now() and supreme_private.may_invite_more(i.issued_by)) end;
$$;
revoke all on function public.supreme_invite_signup_available(uuid,boolean) from public,anon,authenticated;
grant execute on function public.supreme_invite_signup_available(uuid,boolean) to anon;

create or replace function supreme_gateway.prepare_google_invite(p_kind text,p_code uuid,p_verified_email text)
returns text language plpgsql volatile security definer set search_path=pg_catalog as $$
declare address text:=lower(btrim(p_verified_email)); invite supreme_private.friend_invites%rowtype; address_key bytea;
begin
  if p_kind is null or p_kind not in ('app','list') or address is null or char_length(address)>254
    or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then return 'unavailable'; end if;
  if exists(select 1 from auth.users u where lower(btrim(u.email))=address and u.email_confirmed_at is not null) then
    return 'existing';
  end if;
  if not public.supreme_invitation_open(p_code,p_kind='app') then return 'unavailable'; end if;
  if not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit) then
    return 'full';
  end if;
  if p_kind='app' then
    perform pg_advisory_xact_lock(hashtextextended(address,27027));
    select * into invite from supreme_private.friend_invites i where i.code=p_code for update;
    if not found then return 'unavailable'; end if;
    if invite.used_at is not null or invite.expires_at<=now() then return 'unavailable'; end if;
    if not supreme_private.may_invite_more(invite.issuer) then return 'unavailable'; end if;
    address_key:=sha256(convert_to(invite.code::text||':'||address,'UTF8'));
    if invite.verified_address_key is not null and invite.verified_address_key<>address_key then return 'unavailable'; end if;
    if invite.verified_address_key is null then
      if exists(select 1 from supreme_private.friend_invites f where f.code<>p_code and f.used_at is null and f.expires_at>now()
        and f.verified_address_key=sha256(convert_to(f.code::text||':'||address,'UTF8'))) then return 'unavailable'; end if;
      update supreme_private.friend_invites set verified_address_key=address_key where code=p_code;
    end if;
    return 'new';
  end if;
  if supreme_gateway.bind_verified_google_invite(p_kind,p_code,address) then return 'new'; end if;
  return 'unavailable';
end $$;
revoke all on function supreme_gateway.prepare_google_invite(text,uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.prepare_google_invite(text,uuid,text) to supreme_api_gateway;

create or replace function supreme_gateway.bind_verified_google_invite(p_kind text,p_code uuid,p_verified_email text)
returns boolean language sql volatile security definer set search_path=pg_catalog as $$
  select case p_kind when 'list' then public.grocery_prepare_share_signup(p_code,p_verified_email) else false end;
$$;
revoke all on function supreme_gateway.bind_verified_google_invite(text,uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.bind_verified_google_invite(text,uuid,text) to supreme_api_gateway;

create or replace function public.supreme_before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select case when event #>> '{user,app_metadata,provider}' = 'google'
    and exists (select 1 from supreme_private.account_capacity where singleton and registered<account_limit)
    and (exists (select 1 from supreme_private.list_invites i join public.grocery_members m
      on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
      where i.email=lower(btrim(event #>> '{user,email}')) and i.allow_signup and i.expires_at>now()
      and i.revoked_at is null and i.accepted_at is null and supreme_private.may_invite_more(i.issued_by))
    or exists (select 1 from supreme_private.friend_invites f where f.used_at is null and f.expires_at>now()
      and f.verified_address_key=sha256(convert_to(f.code::text||':'||lower(btrim(event #>> '{user,email}')),'UTF8'))
      and supreme_private.may_invite_more(f.issuer)))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

drop function if exists public.supreme_create_app_invitation();
drop function if exists public.supreme_prepare_app_signup(uuid,text);
drop table if exists supreme_private.app_invites;

commit;
