-- The display order is independent of actual purchase dates and quantities.
alter table supreme_private.items add column history_rank bigint;

create function supreme_private.reset_history_rank_on_buy()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if new.last_bought is distinct from old.last_bought then new.history_rank := null; end if;
  return new;
end;
$$;
revoke all on function supreme_private.reset_history_rank_on_buy() from public, anon, authenticated;
create trigger reset_history_rank_on_buy before update of last_bought on supreme_private.items
for each row execute function supreme_private.reset_history_rank_on_buy();

create or replace function supreme_private.read_list(p_list uuid)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'id', l.id, 'revision', l.revision,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'name', i.name, 'active', i.active, 'removed', i.removed, 'generation', i.generation,
      'quantity', i.quantity, 'note', i.note, 'unit', i.unit, 'rank', i.active_rank,
      'lastBought', i.last_bought, 'historyRank', i.history_rank,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('quantity', p.quantity, 'note', p.note, 'unit', p.unit)
        order by p.revision desc) from supreme_private.purchases p
        where p.list_id = i.list_id and p.name = i.name), '[]'::jsonb)
    ) order by i.name) from supreme_private.items i where i.list_id = l.id), '[]'::jsonb)
  ) from public.grocery_lists l where l.id = p_list;
$$;

create function public.grocery_move_bought_for(
  p_list uuid, p_operation_id uuid, p_name text, p_generation uuid,
  p_before text, p_before_generation uuid
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_list uuid;
  v_applied boolean;
begin
  select l.id into v_list from public.grocery_lists l
    join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor for update of l;
  if v_list is null then raise insufficient_privilege using message = 'No grocery list membership'; end if;
  if p_operation_id is null or p_name is null or p_generation is null or
     (p_before is null) <> (p_before_generation is null) or p_name = p_before then
    raise invalid_parameter_value using message = 'Invalid bought reorder';
  end if;
  select r.applied into v_applied from supreme_private.operation_receipts r
    where r.list_id=v_list and r.actor=v_actor and r.operation_id=p_operation_id;
  if found then return jsonb_build_object('applied',v_applied,'snapshot',supreme_private.read_list(v_list)); end if;

  v_applied := exists(select 1 from supreme_private.items i where i.list_id=v_list and i.name=p_name
        and i.generation=p_generation and not i.active and i.last_bought is not null)
    and (p_before is null or exists(select 1 from supreme_private.items i where i.list_id=v_list and i.name=p_before
        and i.generation=p_before_generation and not i.active and i.last_bought is not null));
  if v_applied then
    -- New purchases have positive last_bought revisions and still enter at the top.
    with remaining as (
      select i.name, row_number() over (order by coalesce(i.history_rank,i.last_bought) desc, i.name) * 2 as pos
      from supreme_private.items i where i.list_id=v_list and not i.active and i.last_bought is not null and i.name<>p_name
    ), expanded as (
      select name,pos from remaining
      union all select p_name, coalesce((select pos-1 from remaining where name=p_before), (select coalesce(max(pos),0)+1 from remaining))
    ), ranked as (
      select name, -row_number() over (order by pos) as rank from expanded
    ) update supreme_private.items i set history_rank=r.rank from ranked r where i.list_id=v_list and i.name=r.name;
    update public.grocery_lists set revision=revision+1 where id=v_list;
  end if;
  insert into supreme_private.operation_receipts(list_id,actor,operation_id,applied) values(v_list,v_actor,p_operation_id,v_applied);
  return jsonb_build_object('applied',v_applied,'snapshot',supreme_private.read_list(v_list));
end;
$$;
revoke all on function public.grocery_move_bought_for(uuid,uuid,text,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.grocery_move_bought_for(uuid,uuid,text,uuid,text,uuid) to authenticated;
