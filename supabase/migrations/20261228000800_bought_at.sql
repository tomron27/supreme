begin;

-- When an item left the list as bought. It is a state change that follows an
-- order, not proof of delivery, so nothing may depend on it being exact.
alter table supreme_private.purchases add column bought_at timestamptz;

-- Every path that records a purchase stamps it, without touching the write code.
create function supreme_private.stamp_purchase_time()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if new.bought_at is null then new.bought_at := now(); end if;
  return new;
end $$;
revoke all on function supreme_private.stamp_purchase_time() from public,anon,authenticated,supreme_api_gateway;

create trigger purchases_stamp_time before insert on supreme_private.purchases
  for each row execute function supreme_private.stamp_purchase_time();

-- The history reads the stamp so the app can tell a habit from a one-off.
create or replace function supreme_private.read_list(p_list uuid)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'id', l.id, 'revision', l.revision,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'name', i.name, 'active', i.active, 'removed', i.removed, 'generation', i.generation,
      'quantity', i.quantity, 'note', i.note, 'unit', i.unit, 'rank', i.active_rank,
      'lastBought', i.last_bought, 'historyRank', i.history_rank,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('quantity', p.quantity, 'note', p.note, 'unit', p.unit,
          'boughtAt', p.bought_at) order by p.revision desc) from supreme_private.purchases p
        where p.list_id = i.list_id and p.name = i.name), '[]'::jsonb)
    ) order by i.name) from supreme_private.items i where i.list_id = l.id), '[]'::jsonb)
  ) from public.grocery_lists l where l.id = p_list;
$$;

commit;
