begin;

-- Tom's rule, 31 Dec 2026: the invite in account settings is an app invite.
-- A link lasts a year, a member may make as many links as they like, and what
-- is capped is how many invited people actually join: ten per member, none for
-- an app admin (Tom and Sapir; the admin list is what has_app_role(x,false) reads). A list invite is only the share link from the list's share popup.
alter table supreme_private.friend_invites drop constraint if exists friend_invites_issuer_key;
alter table supreme_private.friend_invites add column if not exists created_at timestamptz not null default now();
alter table supreme_private.friend_invites alter column expires_at set default (now() + interval '1 year');
update supreme_private.friend_invites set expires_at = now() + interval '1 year' where used_at is null;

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
  select count(*) into used from supreme_private.friend_invites i where i.issuer=actor and i.used_at is not null;
  if not admin and used>=10 then
    return jsonb_build_object('state','capped','used',used,'limit',10);
  end if;
  if not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit) then
    return jsonb_build_object('state','full');
  end if;
  -- Every copy is its own link, so each friend can get a different one. A link
  -- stops working when someone joins with it, never before.
  insert into supreme_private.friend_invites(issuer,expires_at) values(actor,now()+interval '1 year')
    returning * into invite;
  return jsonb_build_object('state','ready','code',invite.code,'expiresAt',invite.expires_at,
    'used',used,'limit',case when admin then null else 10 end);
end $$;
revoke all on function public.supreme_copy_friend_invite() from public,anon,authenticated;
grant execute on function public.supreme_copy_friend_invite() to authenticated;

-- What the settings screen shows before it copies anything: how many invited
-- people joined, and whether this member has a cap at all.
create or replace function public.supreme_friend_invite_state()
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); admin boolean; used integer;
begin
  if actor is null then raise insufficient_privilege; end if;
  admin:=supreme_private.has_app_role(actor,false);
  select count(*) into used from supreme_private.friend_invites i where i.issuer=actor and i.used_at is not null;
  return jsonb_build_object('used',used,'limit',case when admin then null else 10 end);
end $$;
revoke all on function public.supreme_friend_invite_state() from public,anon,authenticated;
grant execute on function public.supreme_friend_invite_state() to authenticated;

-- A link from a member who already has ten people joined no longer works.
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
    -- A verified signer must finish the first referral they presented. This
    -- keeps one account from accidentally spending two members' invitations.
    perform pg_advisory_xact_lock(hashtextextended(address,27027));
    select * into invite from supreme_private.friend_invites i where i.code=p_code for update;
    if found then
      if invite.used_at is not null or invite.expires_at<=now() then return 'unavailable'; end if;
      if not supreme_private.has_app_role(invite.issuer,false) and exists (
        select 1 from supreme_private.friend_invites f where f.issuer=invite.issuer and f.used_at is not null
        group by f.issuer having count(*)>=10) then return 'unavailable'; end if;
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
      and f.verified_address_key=sha256(convert_to(f.code::text||':'||lower(btrim(event #>> '{user,email}')),'UTF8'))
      and (supreme_private.has_app_role(f.issuer,false) or
        (select count(*) from supreme_private.friend_invites g where g.issuer=f.issuer and g.used_at is not null)<10)))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

commit;
