begin;

-- Preserve the live list, its identifier, membership, revisions, and purchases.
-- If an installation already has several members, stop rather than guessing who owns it.
do $$ begin
  if (select count(*) from public.grocery_members) > 1 then
    raise exception 'Settle ownership of the existing list before this migration';
  end if;
end $$;
alter table public.grocery_lists rename column singleton to is_legacy;
alter table public.grocery_lists drop constraint grocery_lists_singleton_key,
  drop constraint grocery_lists_singleton_check,
  alter column is_legacy set default false,
  add column name text not null default 'Shopping list' check (name = btrim(name) and char_length(name) between 1 and 60);
create unique index grocery_one_legacy on public.grocery_lists(is_legacy) where is_legacy;
alter table public.grocery_members add column role text not null default 'editor' check (role in ('owner', 'editor'));
update public.grocery_members set role = 'owner' where list_id in (select id from public.grocery_lists where is_legacy);
create index grocery_members_by_user on public.grocery_members(user_id, list_id);
create unique index grocery_one_owner on public.grocery_members(list_id) where role = 'owner';

create table supreme_private.list_invites (
  code uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  email text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  revoked_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null
);
create index list_invites_by_email on supreme_private.list_invites(email, expires_at);
create index list_invites_by_list on supreme_private.list_invites(list_id, created_at);
alter table supreme_private.list_invites enable row level security;
revoke all on supreme_private.list_invites from public, anon, authenticated;

create function public.grocery_create_list(p_name text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); new_id uuid; title text := btrim(p_name);
begin
  if actor is null or not exists (select 1 from public.grocery_members m where m.user_id = actor) then
    raise insufficient_privilege using message = 'List membership required';
  end if;
  if title is null or char_length(title) not between 1 and 60 or title ~ '[[:cntrl:]]' then
    raise invalid_parameter_value using message = 'Invalid list name';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 27004));
  if (select count(*) from public.grocery_members m where m.user_id = actor and m.role = 'owner') >= 20 then
    raise program_limit_exceeded using message = 'List limit reached';
  end if;
  insert into public.grocery_lists(name) values (title) returning id into new_id;
  insert into public.grocery_members(list_id,user_id,role) values (new_id,actor,'owner');
  return new_id;
end $$;

create function public.grocery_create_invite(p_list uuid, p_email text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); email_key text := lower(btrim(p_email)); invite_code uuid;
begin
  -- The same row lock serializes per-list invite limits and duplicate creation.
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where l.id = p_list and m.user_id = actor and m.role = 'owner' for update of l;
  if not found then raise insufficient_privilege using message = 'List owner required'; end if;
  if email_key is null or char_length(email_key) > 254 or email_key !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise invalid_parameter_value using message = 'Invalid email';
  end if;
  select i.code into invite_code from supreme_private.list_invites i
    where i.list_id = p_list and i.email = email_key and i.expires_at > now()
      and i.revoked_at is null and i.accepted_at is null order by i.created_at desc limit 1;
  if found then return invite_code; end if;
  -- Remove old invitation records on the next invite; accepted/cancelled addresses are already cleared.
  delete from supreme_private.list_invites i where i.list_id=p_list and i.expires_at <= now() - interval '7 days';
  if (select count(*) from supreme_private.list_invites i where i.list_id = p_list and i.created_at > now() - interval '24 hours') >= 20 then
    raise program_limit_exceeded using message = 'Daily invite limit reached';
  end if;
  insert into supreme_private.list_invites(list_id,email) values (p_list,email_key) returning code into invite_code;
  return invite_code;
end $$;

create function public.grocery_revoke_invite(p_list uuid, p_code uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not exists (select 1 from public.grocery_members m where m.list_id=p_list and m.user_id=auth.uid() and m.role='owner') then
    raise insufficient_privilege using message = 'List owner required';
  end if;
  update supreme_private.list_invites set revoked_at=now(),email=null
    where list_id=p_list and code=p_code and accepted_at is null and revoked_at is null;
  return found;
end $$;

create function public.grocery_accept_invite(p_code uuid)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); email_key text; invitation supreme_private.list_invites%rowtype;
begin
  select lower(btrim(u.email)) into email_key from auth.users u
    where u.id = actor and u.email_confirmed_at is not null;
  select * into invitation from supreme_private.list_invites i
    where i.code = p_code and email_key is not null and i.revoked_at is null and i.expires_at > now()
      and ((i.accepted_at is null and i.email = email_key) or i.accepted_by = actor) for update;
  if not found then raise insufficient_privilege using message = 'Invitation not available for this account'; end if;
  if not exists (select 1 from public.grocery_members m where m.list_id=invitation.list_id and m.role='owner') then
    raise insufficient_privilege using message = 'Invitation not available for this account';
  end if;
  if invitation.accepted_at is null then
    insert into public.grocery_members(list_id,user_id,role) values (invitation.list_id,actor,'editor') on conflict do nothing;
    update supreme_private.list_invites set accepted_at=now(),accepted_by=actor,email=null where code=invitation.code;
  elsif not exists (select 1 from public.grocery_members m where m.list_id=invitation.list_id and m.user_id=actor) then
    raise insufficient_privilege using message = 'Invitation not available for this account';
  end if;
  return invitation.list_id;
end $$;

-- Only Supabase Auth can call this hook. New email/password/anonymous accounts
-- remain blocked, even when Auth's global switch must allow gated Google signup.
-- This does not add list membership; accepting the email-bound invitation does.
create function public.supreme_before_user_created(event jsonb)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select case when event #>> '{user,app_metadata,provider}' = 'google'
    and exists (select 1 from supreme_private.list_invites i
      join public.grocery_members m on m.list_id=i.list_id and m.role='owner'
      where i.email = lower(btrim(event #>> '{user,email}')) and i.expires_at > now()
        and i.revoked_at is null and i.accepted_at is null)
  then '{}'::jsonb
  else '{"error":{"http_code":403,"message":"This app requires an invitation."}}'::jsonb end;
$$;
revoke all on function public.supreme_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.supreme_before_user_created(jsonb) to supabase_auth_admin;

create function public.grocery_list_directory()
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'legacy',l.is_legacy,'role',m.role)
    order by l.is_legacy desc,l.name,l.id),'[]'::jsonb)
    from public.grocery_lists l join public.grocery_members m on m.list_id=l.id where m.user_id=auth.uid();
$$;
revoke all on function public.grocery_list_directory() from public, anon, authenticated;
grant execute on function public.grocery_list_directory() to authenticated;

create function public.grocery_snapshot_for(p_list uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select supreme_private.read_list(m.list_id) from public.grocery_members m where m.user_id = auth.uid() and m.list_id = p_list;
$$;

create function supreme_private.apply_list(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid default null, p_quantity numeric default null, p_note text default null,
  p_new_name text default null, p_unit text default 'each',
  p_before text default null, p_before_generation uuid default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_list uuid;
  v_revision bigint;
  v_item supreme_private.items%rowtype;
  v_exists boolean;
  v_target text := coalesce(p_new_name, p_name);
  v_can_rename boolean := false;
  v_applied boolean := false;
  v_end_rank bigint;
begin
  -- Serialize writes only within the authorized target list.
  select l.id, l.revision + 1 into v_list, v_revision
    from public.grocery_lists l join public.grocery_members m on m.list_id = l.id
    where l.id = p_list and m.user_id = v_actor for update of l;
  if v_list is null then
    raise insufficient_privilege using message = 'No grocery list membership';
  end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('add', 'edit', 'edit_history', 'delete', 'delete_history', 'buy', 'remove', 'undo', 'move')
    or p_name is null or char_length(p_name) not between 1 and 80 or p_name is not nfc normalized
    or p_name <> btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    or (p_kind <> 'add' and p_generation is null)
    or (p_kind in ('edit', 'edit_history') and (
      p_unit is null or p_unit not in ('each', 'kg') or p_quantity is null or p_quantity > 999
      or (p_unit = 'each' and (p_quantity < 1 or trunc(p_quantity) <> p_quantity))
      or (p_unit = 'kg' and (p_quantity < .001 or round(p_quantity, 3) <> p_quantity))
      or p_note is null or char_length(p_note) > 160
      or char_length(v_target) not between 1 and 80 or v_target is not nfc normalized
      or v_target <> btrim(v_target, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    )) then
    raise invalid_parameter_value using message = 'Invalid grocery operation';
  end if;
  insert into supreme_private.operation_receipts (list_id, actor, operation_id) values (v_list, v_actor, p_operation_id)
    on conflict do nothing;
  if not found then
    select r.applied into v_applied from supreme_private.operation_receipts r
      where r.list_id = v_list and r.actor = v_actor and r.operation_id = p_operation_id;
    return jsonb_build_object('applied', v_applied, 'snapshot', supreme_private.read_list(v_list));
  end if;

  select * into v_item from supreme_private.items i where i.list_id = v_list and i.name = p_name;
  v_exists := found;
  if p_kind = 'add' then
    select coalesce(min(i.active_rank), 0) - 1 into v_end_rank from supreme_private.items i where i.list_id=v_list;
    if not v_exists and p_generation is null then
      insert into supreme_private.items (list_id, name, active, removed, generation, quantity, note, active_rank, last_bought)
        values (v_list, p_name, true, false, p_operation_id, 1, '', v_end_rank, null);
      v_applied := true;
    elsif not v_item.active and v_item.generation = p_generation then
      update supreme_private.items set active = true, removed = false, active_rank = v_end_rank, generation = p_operation_id,
        quantity = case when last_bought is null then 1 else quantity end,
        note = case when last_bought is null then '' else note end,
        unit = case when last_bought is null then 'each' else unit end
        where list_id = v_list and name = p_name;
      v_applied := true;
    end if;
  elsif v_exists and v_item.generation = p_generation then
    if p_kind = 'move' and v_item.active and (
      (p_before is null and p_before_generation is null) or
      (p_before <> p_name and exists(select 1 from supreme_private.items a
        where a.list_id=v_list and a.name=p_before and a.active and a.generation=p_before_generation))
    ) then
      -- Rank only active items. Removed items retain their old rank for undo;
      -- put the new sequence above every stored rank so old ranks cannot tie.
      with ordered as (
        select i.name, row_number() over (order by i.active_rank desc, i.name) * 2 as pos
          from supreme_private.items i where i.list_id=v_list and i.active and i.name<>p_name
      ), with_moved as (
        select o.name, o.pos from ordered o union all
        select p_name, coalesce((select o.pos - 1 from ordered o where o.name=p_before),
          (select coalesce(max(o.pos), 0) + 1 from ordered o))
      ), ranked as (
        select t.name, (select coalesce(max(a.active_rank), 0) from supreme_private.items a where a.list_id=v_list)
          + row_number() over (order by t.pos desc) as rank from with_moved t
      ) update supreme_private.items i set active_rank=r.rank from ranked r where i.list_id=v_list and i.name=r.name;
      v_applied := true;
    elsif p_kind = 'undo' and v_item.removed then
      update supreme_private.items set active = true, removed = false, generation = p_operation_id where list_id = v_list and name = p_name;
      v_applied := true;
    elsif (p_kind = 'edit' and v_item.active) or
          (p_kind = 'edit_history' and not v_item.active and v_item.last_bought is not null) then
      if v_target <> p_name then
        -- A removed, never bought name has no saved metadata to keep. An active
        -- name or real history record cannot be overwritten by a rename.
        delete from supreme_private.items where list_id = v_list and name = v_target and not active and last_bought is null;
        select not exists(select 1 from supreme_private.items where list_id = v_list and name = v_target) into v_can_rename;
      end if;
      if v_target = p_name or v_can_rename then
        update supreme_private.items set name = v_target, quantity = p_quantity, note = p_note, unit = p_unit,
          generation = case when v_target <> p_name then p_operation_id else generation end
          where list_id = v_list and name = p_name;
        v_applied := true;
      end if;
    elsif (p_kind = 'delete' and v_item.active) or
          (p_kind = 'delete_history' and not v_item.active and v_item.last_bought is not null) then
      delete from supreme_private.items where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'remove' and v_item.active then
      update supreme_private.items set active = false, removed = true, generation = p_operation_id where list_id = v_list and name = p_name;
      v_applied := true;
    elsif p_kind = 'buy' and v_item.active then
      update supreme_private.items set active = false, generation = p_operation_id, last_bought = v_revision
        where list_id = v_list and name = p_name;
      insert into supreme_private.purchases (list_id, name, revision, quantity, note, unit)
        values (v_list, p_name, v_revision, v_item.quantity, v_item.note, v_item.unit);
      delete from supreme_private.purchases p where p.list_id = v_list and p.name = p_name
        and p.revision in (select old.revision from supreme_private.purchases old
          where old.list_id = v_list and old.name = p_name order by old.revision desc offset 20);
      v_applied := true;
    end if;
  end if;

  if v_applied then
    update public.grocery_lists set revision = v_revision where id = v_list;
    update supreme_private.operation_receipts set applied = true
      where list_id = v_list and actor = v_actor and operation_id = p_operation_id;
  end if;
  -- Calling a stable helper in a new statement sees the writes above.
  return jsonb_build_object('applied', v_applied,
    'snapshot', supreme_private.read_list(v_list));
end;
$$;

create function public.grocery_apply_for(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid default null, p_quantity numeric default null, p_note text default null,
  p_new_name text default null, p_unit text default 'each',
  p_before text default null, p_before_generation uuid default null
)
returns jsonb language sql security definer set search_path = pg_catalog as $$
  select supreme_private.apply_list(p_list,p_operation_id,p_kind,p_name,p_generation,p_quantity,p_note,p_new_name,p_unit,p_before,p_before_generation);
$$;

-- Keep older staged browsers on the legacy list, never on an arbitrary new list.
create or replace function public.grocery_snapshot()
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select public.grocery_snapshot_for(l.id) from public.grocery_lists l where l.is_legacy;
$$;
create or replace function public.grocery_apply(
  p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid default null, p_quantity numeric default null, p_note text default null,
  p_new_name text default null, p_unit text default 'each'
)
returns jsonb language sql security definer set search_path = pg_catalog as $$
  select supreme_private.apply_list((select l.id from public.grocery_lists l where l.is_legacy),
    p_operation_id,p_kind,p_name,p_generation,p_quantity,p_note,p_new_name,p_unit,null,null);
$$;

revoke all on function supreme_private.apply_list(uuid,uuid,text,text,uuid,numeric,text,text,text,text,uuid),
  public.grocery_create_list(text), public.grocery_create_invite(uuid,text), public.grocery_revoke_invite(uuid,uuid),
  public.grocery_accept_invite(uuid), public.grocery_snapshot_for(uuid),
  public.grocery_apply_for(uuid,uuid,text,text,uuid,numeric,text,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.grocery_create_list(text), public.grocery_create_invite(uuid,text), public.grocery_revoke_invite(uuid,uuid),
  public.grocery_accept_invite(uuid), public.grocery_snapshot_for(uuid),
  public.grocery_apply_for(uuid,uuid,text,text,uuid,numeric,text,text,text,text,uuid) to authenticated;

create or replace function public.supreme_record_diagnostics(p_events jsonb, p_build text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not exists (select 1 from public.grocery_members m where m.user_id = auth.uid()) then
    raise insufficient_privilege using message = 'No diagnostics membership';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' or length(p_events::text) > 24000 then
    raise invalid_parameter_value using message = 'Invalid diagnostics batch';
  end if;
  if jsonb_array_length(p_events) > 40 or p_build is null or p_build !~ '^(local|[a-f0-9]{12})$' then
    raise invalid_parameter_value using message = 'Invalid diagnostics batch';
  end if;
  perform pg_advisory_xact_lock(51671, 20261224);
  insert into supreme_private.diagnostic_events(source,event_id,operation_id,event_kind,outcome,action_kind,error_code,queue_size,revision,attempt,app_build,client_at)
  select 'client', t.id, t."operationId", t.event, t.outcome, t.action, t."errorCode", t."queueSize", t.revision, t.attempt, p_build, t.time
  from jsonb_to_recordset(p_events) as t(id uuid, time timestamptz, event text, outcome text,
    action text, "operationId" uuid, "queueSize" integer, revision integer, attempt integer, "errorCode" text)
  where t.id is not null and t.time between now() - interval '25 hours' and now() + interval '10 minutes'
    and t.event in ('app.start','app.error','app.pwa','auth.link_request','auth.link_callback','auth.session','auth.signout',
      'list.action','list.snapshot','list.write','sync.connection','sync.storage','sync.realtime','sync.retry')
    and (t.outcome is null or t.outcome in ('started','ok','failed','denied','skipped','applied','noop','retry','offline','online','persistent','memory'))
    and (t.action is null or t.action in ('add','restore','edit','edit_history','delete','delete_history','buy','remove','undo','move'))
    and (t."errorCode" is null or t."errorCode" ~ '^(42501|22023|22P02|22P05|over_email_send_rate_limit|over_request_rate_limit|invalid_credentials|otp_expired|flow_state_not_found|bad_code_verifier|user_not_found|signup_disabled|TimeoutError|AbortError|unclassified|http_[45][0-9]{2})$')
    and coalesce(t."queueSize",0) >= 0 and coalesce(t.revision,0) >= 0 and coalesce(t.attempt,0) >= 0
  on conflict (source,event_id) do nothing;
  perform supreme_private.prune_diagnostics();
end;
$$;

commit;
