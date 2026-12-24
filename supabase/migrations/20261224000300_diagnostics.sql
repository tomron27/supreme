begin;

-- Private, bounded diagnostics, distinct from grocery contents and receipts.
create table supreme_private.diagnostic_events (
  seq bigint generated always as identity primary key,
  source text not null check (source in ('client','database')),
  event_id uuid not null,
  operation_id uuid,
  event_kind text not null,
  outcome text,
  action_kind text,
  error_code text,
  queue_size integer,
  revision integer,
  attempt integer,
  app_build text,
  client_at timestamptz,
  received_at timestamptz not null default clock_timestamp(),
  unique (source, event_id)
);
alter table supreme_private.diagnostic_events enable row level security;
revoke all on supreme_private.diagnostic_events from public, anon, authenticated;

create function supreme_private.prune_diagnostics()
returns void language sql set search_path = pg_catalog as $$
  delete from supreme_private.diagnostic_events
    where received_at < clock_timestamp() - interval '14 days'
       or seq < (select min(recent.seq) from (
          select seq from supreme_private.diagnostic_events order by seq desc limit 4000
       ) recent);
$$;
-- Use the 4,000th boundary, not the oldest existing row, and prune on every
-- write. The fixed count applies even on plans without a scheduler.
revoke all on function supreme_private.prune_diagnostics() from public, anon, authenticated;

create function public.supreme_record_diagnostics(p_events jsonb, p_build text)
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
    and (t.action is null or t.action in ('add','restore','edit','edit_history','delete','delete_history','buy','remove','undo'))
    and (t."errorCode" is null or t."errorCode" ~ '^(42501|22023|22P02|22P05|over_email_send_rate_limit|over_request_rate_limit|invalid_credentials|otp_expired|flow_state_not_found|bad_code_verifier|user_not_found|signup_disabled|TimeoutError|AbortError|unclassified|http_[45][0-9]{2})$')
    and coalesce(t."queueSize",0) >= 0 and coalesce(t.revision,0) >= 0 and coalesce(t.attempt,0) >= 0
  on conflict (source,event_id) do nothing;
  perform supreme_private.prune_diagnostics();
end;
$$;
revoke all on function public.supreme_record_diagnostics(jsonb,text) from public, anon, authenticated;
grant execute on function public.supreme_record_diagnostics(jsonb,text) to authenticated;

create function supreme_private.record_grocery_decision()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare done boolean;
begin
  -- Deferred once per newly inserted receipt. Reads its final decision and
  -- commits or rolls back alongside the grocery transaction.
  select r.applied into done from supreme_private.operation_receipts r
    where r.list_id = new.list_id and r.actor = new.actor and r.operation_id = new.operation_id;
  if not found then return null; end if;
  perform pg_advisory_xact_lock(51671, 20261224);
  insert into supreme_private.diagnostic_events(source,event_id,operation_id,event_kind,outcome)
    values ('database',new.operation_id,new.operation_id,'database.grocery_decision',case when done then 'applied' else 'noop' end)
    on conflict (source,event_id) do nothing;
  perform supreme_private.prune_diagnostics();
  return null;
end;
$$;
revoke all on function supreme_private.record_grocery_decision() from public, anon, authenticated;
create constraint trigger supreme_operation_diagnostics
  after insert on supreme_private.operation_receipts deferrable initially deferred
  for each row execute function supreme_private.record_grocery_decision();

commit;
