begin;

-- App access is independent of list membership. Never store a list ID here.
create table supreme_private.app_invites (
  code uuid primary key default gen_random_uuid(),
  issued_by uuid references auth.users(id) on delete set null,
  email text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  consumed_at timestamptz,
  check (email is null or (email=lower(btrim(email)) and char_length(email) between 3 and 254)),
  check (consumed_at is null or email is null)
);
alter table supreme_private.app_invites enable row level security;
revoke all on supreme_private.app_invites from public, anon, authenticated;
create index app_invites_email on supreme_private.app_invites (email) where email is not null;

create function public.supreme_can_invite_users()
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select supreme_private.has_app_role(auth.uid(),true);
$$;
revoke all on function public.supreme_can_invite_users() from public,anon,authenticated;
grant execute on function public.supreme_can_invite_users() to authenticated;

create function public.supreme_create_app_invitation()
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); invite supreme_private.app_invites%rowtype;
begin
  if not supreme_private.has_app_role(actor,true) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,27009));
  delete from supreme_private.app_invites where issued_by=actor and expires_at<=now()-interval '7 days';
  if (select count(*) from supreme_private.app_invites where issued_by=actor and created_at>now()-interval '24 hours')>=20 then
    raise program_limit_exceeded using message='Daily invite limit reached'; end if;
  insert into supreme_private.app_invites(issued_by) values(actor) returning * into invite;
  return jsonb_build_object('code',invite.code,'expiresAt',invite.expires_at);
end $$;
revoke all on function public.supreme_create_app_invitation() from public,anon,authenticated;
grant execute on function public.supreme_create_app_invitation() to authenticated;

-- The bearer already has the random code. This reveals no email, list title,
-- issuer, or user record. List links that do not permit signup still allow sign-in.
create function public.supreme_invite_signup_available(p_code uuid,p_app_only boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select case when p_app_only then exists (
      select 1 from supreme_private.app_invites a where a.code=p_code and a.consumed_at is null
        and a.expires_at>now() and supreme_private.has_app_role(a.issued_by,true))
    else exists (select 1 from supreme_private.list_invites i join public.grocery_members m
        on m.list_id=i.list_id and m.user_id=i.issued_by and m.role='owner'
      where i.code=p_code and i.allow_signup and i.bearer_link and i.accepted_at is null
        and i.revoked_at is null and i.expires_at>now() and supreme_private.has_app_role(i.issued_by,true)) end;
$$;
revoke all on function public.supreme_invite_signup_available(uuid,boolean) from public,anon,authenticated;
grant execute on function public.supreme_invite_signup_available(uuid,boolean) to anon;

create function public.supreme_prepare_app_signup(p_code uuid,p_email text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare address text:=lower(btrim(p_email)); invite supreme_private.app_invites%rowtype;
begin
  if address is null or char_length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then return false; end if;
  select * into invite from supreme_private.app_invites a where a.code=p_code and a.consumed_at is null and a.expires_at>now() for update;
  if not found or not supreme_private.has_app_role(invite.issued_by,true)
    or (invite.email is not null and invite.email<>address)
    or not exists (select 1 from supreme_private.account_capacity where singleton and registered<account_limit) then return false; end if;
  if invite.email is null then update supreme_private.app_invites set email=address where code=p_code; end if;
  return true;
end $$;
revoke all on function public.supreme_prepare_app_signup(uuid,text) from public,anon,authenticated;
grant execute on function public.supreme_prepare_app_signup(uuid,text) to anon;

create or replace function public.supreme_before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select case when event #>> '{user,app_metadata,provider}' = 'google'
    and exists (select 1 from supreme_private.account_capacity where singleton and registered<account_limit)
    and (exists (select 1 from supreme_private.list_invites i join public.grocery_members m
      on m.list_id=i.list_id and m.user_id=i.issued_by and m.role='owner'
      where i.email=lower(btrim(event #>> '{user,email}')) and i.allow_signup and i.expires_at>now()
      and i.revoked_at is null and i.accepted_at is null and supreme_private.has_app_role(i.issued_by,true))
    or exists (select 1 from supreme_private.app_invites a where a.email=lower(btrim(event #>> '{user,email}'))
      and a.expires_at>now() and a.consumed_at is null and supreme_private.has_app_role(a.issued_by,true)))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

-- Only a successful Google account insert consumes the prepared email. Never
-- insert a grocery membership; the new account can create its own first list.
create function supreme_private.finish_app_signup()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.raw_app_meta_data ->> 'provider' is distinct from 'google' or new.email is null then return new; end if;
  update supreme_private.app_invites a set consumed_at=now(),email=null
    where a.email=lower(btrim(new.email)) and a.expires_at>now() and a.consumed_at is null
      and supreme_private.has_app_role(a.issued_by,true);
  if found then
    insert into supreme_private.list_creation_grants(user_id) values(new.id) on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function supreme_private.finish_app_signup() from public,anon,authenticated;
create trigger supreme_finish_app_signup after insert on auth.users for each row execute function supreme_private.finish_app_signup();
commit;
