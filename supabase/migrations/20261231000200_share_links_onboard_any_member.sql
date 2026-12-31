begin;

-- Tom's rule, 31 Dec 2026: any member's list share link may bring in a brand-new
-- person, not only an admin's link. A join that way counts toward the same
-- ten-joined-friends cap as a settings invite, and only when someone registers.
alter table supreme_private.list_invites add column if not exists signup_at timestamptz;

create or replace function supreme_private.friend_invite_joins(p_issuer uuid)
returns integer language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select count(*) from supreme_private.friend_invites f
      where f.issuer=p_issuer and f.used_at is not null),0)
       + coalesce((select count(*) from supreme_private.list_invites l
      where l.issued_by=p_issuer and l.signup_at is not null),0);
$$;
revoke all on function supreme_private.friend_invite_joins(uuid) from public,anon,authenticated;

create or replace function supreme_private.may_invite_more(p_issuer uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select supreme_private.has_app_role(p_issuer,false)
    or supreme_private.friend_invite_joins(p_issuer) < 10;
$$;
revoke all on function supreme_private.may_invite_more(uuid) from public,anon,authenticated;

-- A share link from any member or editor can onboard, while that member still
-- has room under the cap.
create or replace function supreme_private.issue_bearer_list_invite(p_list uuid,p_create boolean,p_role text,p_unified boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid:=auth.uid(); i supreme_private.list_invites%rowtype; onboard boolean;
begin
  if p_create is null or p_unified is null or p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value; end if;
  if p_create then
    perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
      where l.id=p_list and m.user_id=actor and m.role in ('owner','editor') for update of l;
  else
    perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role in ('owner','editor');
  end if;
  if not found then raise insufficient_privilege using message='List editor required'; end if;
  onboard:=supreme_private.may_invite_more(actor);
  select * into i from supreme_private.list_invites li where li.list_id=p_list and li.issued_by=actor and li.bearer_link and li.share_role=p_role
    and li.agent_redeemable=p_unified and (not p_unified or li.email is null)
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() order by li.created_at desc limit 1;
  if not found then
    if not p_create then return null; end if;
    delete from supreme_private.list_invites li where li.list_id=p_list and li.expires_at<=now()-interval '7 days';
    if (select count(*) from supreme_private.list_invites li where li.list_id=p_list and li.created_at>now()-interval '24 hours')>=20 then
      raise program_limit_exceeded using message='Daily invite limit reached';
    end if;
    insert into supreme_private.list_invites(list_id,email,issued_by,allow_signup,bearer_link,share_role,agent_redeemable,share_handle)
      values(p_list,null,actor,onboard,true,p_role,p_unified,case when p_unified then gen_random_uuid() end) returning * into i;
  end if;
  return jsonb_build_object('code',i.code,'expiresAt',i.expires_at,'mayOnboard',i.allow_signup and onboard,'role',i.share_role);
end $$;
revoke all on function supreme_private.issue_bearer_list_invite(uuid,boolean,text,boolean) from public,anon,authenticated,supreme_api_gateway;

create or replace function public.grocery_prepare_share_signup(p_code uuid,p_email text)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare address text:=lower(btrim(p_email)); i supreme_private.list_invites%rowtype;
begin
  if address is null or char_length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    return false;
  end if;
  select * into i from supreme_private.list_invites li where li.code=p_code and li.bearer_link and li.allow_signup
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() for update;
  if not found or not supreme_private.may_invite_more(i.issued_by)
    or not exists(select 1 from public.grocery_members m where m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor'))
    or not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit)
    or (i.email is not null and i.email<>address) then return false; end if;
  if i.email is null then update supreme_private.list_invites set email=address where code=i.code; end if;
  return true;
end $$;
revoke all on function public.grocery_prepare_share_signup(uuid,text) from public,anon,authenticated;

create or replace function public.supreme_invite_signup_available(p_code uuid,p_app_only boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select case when p_app_only then exists (
      select 1 from supreme_private.app_invites a where a.code=p_code and a.consumed_at is null
        and a.expires_at>now() and supreme_private.has_app_role(a.issued_by,true))
    else exists (select 1 from supreme_private.list_invites i join public.grocery_members m
        on m.list_id=i.list_id and m.user_id=i.issued_by and m.role='owner'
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
    if found then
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
  end if;
  if supreme_gateway.bind_verified_google_invite(p_kind,p_code,address) then return 'new'; end if;
  return 'unavailable';
end $$;
revoke all on function supreme_gateway.prepare_google_invite(text,uuid,text) from public,anon,authenticated;
grant execute on function supreme_gateway.prepare_google_invite(text,uuid,text) to supreme_api_gateway;

create or replace function public.supreme_before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select case when event #>> '{user,app_metadata,provider}' = 'google'
    and exists (select 1 from supreme_private.account_capacity where singleton and registered<account_limit)
    and (exists (select 1 from supreme_private.list_invites i join public.grocery_members m
      on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
      where i.email=lower(btrim(event #>> '{user,email}')) and i.allow_signup and i.expires_at>now()
      and i.revoked_at is null and i.accepted_at is null and supreme_private.may_invite_more(i.issued_by))
    or exists (select 1 from supreme_private.app_invites a where a.email=lower(btrim(event #>> '{user,email}'))
      and a.expires_at>now() and a.consumed_at is null and supreme_private.has_app_role(a.issued_by,true))
    or exists (select 1 from supreme_private.friend_invites f where f.used_at is null and f.expires_at>now()
      and f.verified_address_key=sha256(convert_to(f.code::text||':'||lower(btrim(event #>> '{user,email}')),'UTF8'))
      and supreme_private.may_invite_more(f.issuer)))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

-- Stamp the share link a new account came through, so the issuer's tally is real.
create or replace function supreme_private.finish_friend_signup()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare address text:=lower(btrim(coalesce(new.email,'')));
begin
  if new.raw_app_meta_data ->> 'provider' is distinct from 'google' or new.email is null then return new; end if;
  update supreme_private.friend_invites i set used_at=now(),verified_address_key=null
    where i.used_at is null and i.expires_at>now()
      and i.verified_address_key=sha256(convert_to(i.code::text||':'||address,'UTF8'));
  if found then
    insert into supreme_private.list_creation_grants(user_id) values(new.id) on conflict do nothing;
  end if;
  update supreme_private.list_invites li set signup_at=now()
    where li.email=address and li.allow_signup and li.signup_at is null and li.revoked_at is null;
  return new;
end $$;
revoke all on function supreme_private.finish_friend_signup() from public,anon,authenticated;

create or replace function public.supreme_copy_friend_invite()
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); invite supreme_private.friend_invites%rowtype; admin boolean; used integer;
begin
  if not exists(select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null) then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,27026));
  admin:=supreme_private.has_app_role(actor,false);
  delete from supreme_private.friend_invites i
    where i.issuer=actor and i.used_at is null and i.expires_at<=now()-interval '7 days';
  used:=supreme_private.friend_invite_joins(actor);
  if not admin and used>=10 then
    return jsonb_build_object('state','capped','used',used,'limit',10);
  end if;
  if not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit) then
    return jsonb_build_object('state','full');
  end if;
  insert into supreme_private.friend_invites(issuer,expires_at) values(actor,now()+interval '1 year')
    returning * into invite;
  return jsonb_build_object('state','ready','code',invite.code,'expiresAt',invite.expires_at,
    'used',used,'limit',case when admin then null else 10 end);
end $$;
revoke all on function public.supreme_copy_friend_invite() from public,anon,authenticated;
grant execute on function public.supreme_copy_friend_invite() to authenticated;

create or replace function public.supreme_friend_invite_state()
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); admin boolean; used integer;
begin
  if actor is null then raise insufficient_privilege; end if;
  admin:=supreme_private.has_app_role(actor,false);
  used:=supreme_private.friend_invite_joins(actor);
  return jsonb_build_object('used',used,'limit',case when admin then null else 10 end);
end $$;
revoke all on function public.supreme_friend_invite_state() from public,anon,authenticated;
grant execute on function public.supreme_friend_invite_state() to authenticated;

commit;
