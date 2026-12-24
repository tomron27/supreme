begin;

-- This private configuration is provisioned by the project owner on each deployment.
-- A confirmed account may be an app admin without authority to onboard new users.
create table supreme_private.app_admins (
  email text primary key check (email=lower(btrim(email)) and char_length(email) between 3 and 254),
  may_onboard boolean not null default false
);
alter table supreme_private.app_admins enable row level security;
revoke all on supreme_private.app_admins from public, anon, authenticated;
create unique index supreme_one_onboarder on supreme_private.app_admins(may_onboard) where may_onboard;

create function supreme_private.has_app_role(p_user uuid, p_onboard boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists (select 1 from auth.users u join supreme_private.app_admins a on a.email=lower(btrim(u.email))
    where u.id=p_user and u.email_confirmed_at is not null and (not p_onboard or a.may_onboard));
$$;
revoke all on function supreme_private.has_app_role(uuid,boolean) from public, anon, authenticated;

-- Seed from all existing Auth accounts and serialize future changes on one row.
-- An AFTER INSERT trigger counts actual inserted rows, never failed/conflicting attempts.
lock table auth.users in share row exclusive mode;
create table supreme_private.account_capacity (
  singleton boolean primary key default true check (singleton),
  account_limit integer not null check (account_limit between 1 and 10000),
  registered integer not null check (registered >= 0 and registered <= account_limit)
);
insert into supreme_private.account_capacity(account_limit,registered) select 10,count(*) from auth.users;
alter table supreme_private.account_capacity enable row level security;
revoke all on supreme_private.account_capacity from public, anon, authenticated;
create function supreme_private.count_supreme_account()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='INSERT' then
    update supreme_private.account_capacity set registered=registered+1 where singleton and registered<account_limit;
    if not found then raise exception 'Registration is unavailable' using errcode='23514'; end if;
    return new;
  end if;
  update supreme_private.account_capacity set registered=registered-1 where singleton;
  return old;
end $$;
revoke all on function supreme_private.count_supreme_account() from public, anon, authenticated;
create trigger supreme_account_capacity after insert or delete on auth.users
  for each row execute function supreme_private.count_supreme_account();

alter table supreme_private.list_invites add column issued_by uuid references auth.users(id) on delete set null,
  add column allow_signup boolean not null default false;
-- A list cannot change its owner through the app. Its owner at the upgrade issued its old invitations.
update supreme_private.list_invites i set issued_by=m.user_id,allow_signup=true
  from public.grocery_members m where m.list_id=i.list_id and m.role='owner'
  and i.accepted_at is null and i.revoked_at is null and i.expires_at>now();

create function supreme_private.issue_list_invite(p_list uuid, p_email text, p_existing_only boolean)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); email_key text := lower(btrim(p_email)); invite_code uuid; may_onboard boolean; existing_account boolean;
begin
  -- The same row lock serializes per-list invite limits and duplicate creation.
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where l.id = p_list and m.user_id = actor and m.role = 'owner' for update of l;
  if not found then raise insufficient_privilege using message = 'List owner required'; end if;
  if email_key is null or char_length(email_key) > 254 or email_key !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise invalid_parameter_value using message = 'Invalid email';
  end if;
  select exists (select 1 from auth.users u
      where lower(btrim(u.email))=email_key and u.email_confirmed_at is not null) into existing_account;
  may_onboard := not p_existing_only and supreme_private.has_app_role(actor, true);
  if not existing_account and not may_onboard then
    raise insufficient_privilege using message = 'Invitation not available';
  end if;
  select i.code into invite_code from supreme_private.list_invites i
    where i.list_id = p_list and i.email = email_key and i.expires_at > now()
      and (existing_account or (i.allow_signup and i.issued_by = actor))
      and i.revoked_at is null and i.accepted_at is null order by i.created_at desc limit 1;
  if found then return invite_code; end if;
  -- Remove old invitation records on the next invite; accepted/cancelled addresses are already cleared.
  delete from supreme_private.list_invites i where i.list_id=p_list and i.expires_at <= now() - interval '7 days';
  if (select count(*) from supreme_private.list_invites i where i.list_id = p_list and i.created_at > now() - interval '24 hours') >= 20 then
    raise program_limit_exceeded using message = 'Daily invite limit reached';
  end if;
  insert into supreme_private.list_invites(list_id,email,issued_by,allow_signup) values (p_list,email_key,actor,may_onboard and not existing_account) returning code into invite_code;
  return invite_code;
end $$;

revoke all on function supreme_private.issue_list_invite(uuid,text,boolean) from public, anon, authenticated;
create or replace function public.grocery_create_invite(p_list uuid, p_email text)
returns uuid language sql security definer set search_path=pg_catalog as $$
  select supreme_private.issue_list_invite(p_list,p_email,false);
$$;

create or replace function public.supreme_before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select case when event #>> '{user,app_metadata,provider}' = 'google'
    and exists (select 1 from supreme_private.account_capacity where singleton and registered<account_limit)
    and exists (select 1 from supreme_private.list_invites i join public.grocery_members m
      on m.list_id=i.list_id and m.user_id=i.issued_by and m.role='owner'
      where i.email=lower(btrim(event #>> '{user,email}')) and i.allow_signup and i.expires_at>now()
      and i.revoked_at is null and i.accepted_at is null and supreme_private.has_app_role(i.issued_by,true))
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation and an available account slot."}}'::jsonb end;
$$;

-- Only current app admins can inspect aggregate usage. Nobody can edit roles or the cap from a client.
create function public.supreme_registration_status()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select jsonb_build_object('limit',account_limit,'registered',registered,'mayOnboard',supreme_private.has_app_role(auth.uid(),true))
    from supreme_private.account_capacity where singleton and supreme_private.has_app_role(auth.uid(),false);
$$;
revoke all on function public.supreme_registration_status() from public, anon, authenticated;
grant execute on function public.supreme_registration_status() to authenticated;
commit;
