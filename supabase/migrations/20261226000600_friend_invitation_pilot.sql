begin;

-- One app-only invitation per confirmed member in this pilot. The existing
-- onboarder and list-sharing paths are independent and retain their grants.
create table supreme_private.friend_invites (
  code uuid primary key default gen_random_uuid(),
  issuer uuid not null unique references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days'),
  verified_address_key bytea,
  used_at timestamptz,
  check (used_at is null or verified_address_key is null)
);
alter table supreme_private.friend_invites enable row level security;
revoke all on supreme_private.friend_invites from public,anon,authenticated,supreme_api_gateway;

create function public.supreme_copy_friend_invite()
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); invite supreme_private.friend_invites%rowtype;
begin
  if not exists(select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null) then
    raise insufficient_privilege;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,27026));
  select * into invite from supreme_private.friend_invites i where i.issuer=actor;
  if found and (invite.used_at is not null or invite.expires_at<=now()) then
    return jsonb_build_object('state','spent');
  end if;
  if not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit) then
    return jsonb_build_object('state','full');
  end if;
  if invite.code is null then
    insert into supreme_private.friend_invites(issuer) values(actor) returning * into invite;
  end if;
  return jsonb_build_object('state','ready','code',invite.code,'expiresAt',invite.expires_at);
end $$;
revoke all on function public.supreme_copy_friend_invite() from public,anon,authenticated;
grant execute on function public.supreme_copy_friend_invite() to authenticated;

-- Invite holders only learn whether the bearer link is usable. No address,
-- name, list details, account result or seat count is exposed here.
create function public.supreme_invitation_open(p_code uuid,p_app_only boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select case when p_app_only then
    public.supreme_invite_signup_available(p_code,true) or exists (
      select 1 from supreme_private.friend_invites i where i.code=p_code and i.used_at is null and i.expires_at>now())
  else exists (select 1 from supreme_private.list_invites i join public.grocery_members m
    on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
    where i.code=p_code and i.revoked_at is null and i.accepted_at is null and i.expires_at>now()) end;
$$;
revoke all on function public.supreme_invitation_open(uuid,boolean) from public,anon,authenticated;
grant execute on function public.supreme_invitation_open(uuid,boolean) to anon,authenticated;

-- Called only by the existing gateway with a verified Google identity. The
-- first prospective account presenting that identity reserves this code; opening
-- the URL or arriving signed in never reserves or consumes it. Store no email.
create function supreme_gateway.prepare_google_invite(p_kind text,p_code uuid,p_verified_email text)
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
    -- A verified signer must finish the first referral they presented. This
    -- keeps one account from accidentally spending two members' invitations.
    perform pg_advisory_xact_lock(hashtextextended(address,27027));
    select * into invite from supreme_private.friend_invites i where i.code=p_code for update;
    if found then
      if invite.used_at is not null or invite.expires_at<=now() then return 'unavailable'; end if;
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
      and i.revoked_at is null and i.accepted_at is null and supreme_private.has_app_role(i.issued_by,true))
    or exists (select 1 from supreme_private.app_invites a where a.email=lower(btrim(event #>> '{user,email}'))
      and a.expires_at>now() and a.consumed_at is null and supreme_private.has_app_role(a.issued_by,true))
    or exists (select 1 from supreme_private.friend_invites f where f.used_at is null and f.expires_at>now()
      and f.verified_address_key=sha256(convert_to(f.code::text||':'||lower(btrim(event #>> '{user,email}')),'UTF8'))))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

-- The existing AFTER INSERT capacity trigger still locks the cap row and
-- rejects an overflow transaction. A rollback also undoes this consumption.
create function supreme_private.finish_friend_signup()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.raw_app_meta_data ->> 'provider' is distinct from 'google' or new.email is null then return new; end if;
  update supreme_private.friend_invites i set used_at=now(),verified_address_key=null
    where i.used_at is null and i.expires_at>now()
      and i.verified_address_key=sha256(convert_to(i.code::text||':'||lower(btrim(new.email)),'UTF8'));
  if found then
    insert into supreme_private.list_creation_grants(user_id) values(new.id) on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function supreme_private.finish_friend_signup() from public,anon,authenticated;
create trigger supreme_finish_friend_signup after insert on auth.users for each row execute function supreme_private.finish_friend_signup();

commit;
