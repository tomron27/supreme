-- A personal category is a UI grouping. The server moves only the specified
-- active members of that group, without changing any other item's slot.
create function public.grocery_move_slots_for(p_list uuid,p_operation_id uuid,p_name text,p_before text,p_cohort jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_actor uuid := auth.uid(); next_revision bigint; current_cohort jsonb;
  old_names text[]; new_names text[]; anchor int; applied boolean := false;
begin
  select l.revision + 1 into next_revision from public.grocery_lists l
    join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor for update of l;
  if next_revision is null then raise insufficient_privilege using message='No grocery list membership'; end if;
  if p_operation_id is null or p_name is null or p_before=p_name or jsonb_typeof(p_cohort) is distinct from 'array' then
    raise invalid_parameter_value using message='Invalid slot move';
  end if;
  if jsonb_array_length(p_cohort) not between 2 and 2000 or exists (
      select 1 from jsonb_array_elements(p_cohort) e
      where jsonb_typeof(e->'name') is distinct from 'string' or jsonb_typeof(e->'generation') is distinct from 'string'
    ) then raise invalid_parameter_value using message='Invalid slot move'; end if;
  old_names := array(select e->>'name' from jsonb_array_elements(p_cohort) with ordinality as a(e,ord) order by ord);
  if not p_name=any(old_names) or (p_before is not null and not p_before=any(old_names)) then
    raise invalid_parameter_value using message='Invalid slot move';
  end if;
  insert into supreme_private.operation_receipts(list_id,actor,operation_id) values(p_list,v_actor,p_operation_id) on conflict do nothing;
  if not found then
    select r.applied into applied from supreme_private.operation_receipts r
      where r.list_id=p_list and r.actor=v_actor and r.operation_id=p_operation_id;
    return jsonb_build_object('applied',applied,'snapshot',supreme_private.read_list(p_list));
  end if;
  select jsonb_agg(jsonb_build_object('name',i.name,'generation',i.generation) order by i.active_rank desc,i.name)
    into current_cohort from supreme_private.items i where i.list_id=p_list and i.active and i.name=any(old_names);
  if current_cohort=p_cohort then
    anchor:=coalesce(array_position(old_names,p_before)*2-1,cardinality(old_names)*2+1);
    new_names:=array(select n.name from (
      select a.name,a.ord*2 as pos from unnest(old_names) with ordinality a(name,ord) where a.name<>p_name
      union all select p_name,anchor
    ) n order by n.pos);
    if new_names<>old_names then
      with ranked as (
        select i.name,i.active_rank,row_number() over(order by i.active_rank desc,i.name) as pos
        from supreme_private.items i where i.list_id=p_list
      ), slots as (
        select a.name, r.pos from ranked r join unnest(old_names) with ordinality b(name,ord) on b.name=r.name
          join unnest(new_names) with ordinality a(name,ord) on a.ord=b.ord
        union all select r.name,r.pos from ranked r where not r.name=any(old_names)
      ), next_ranks as (
        select s.name,(select max(active_rank) from ranked)+row_number() over(order by s.pos desc) as new_rank from slots s
      ) update supreme_private.items i set active_rank=n.new_rank from next_ranks n where i.list_id=p_list and i.name=n.name;
      update public.grocery_lists set revision=next_revision where id=p_list;
      update supreme_private.operation_receipts r set applied=true where r.list_id=p_list and r.actor=v_actor and r.operation_id=p_operation_id;
      applied:=true;
    end if;
  end if;
  return jsonb_build_object('applied',applied,'snapshot',supreme_private.read_list(p_list));
end $$;
revoke all on function public.grocery_move_slots_for(uuid,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.grocery_move_slots_for(uuid,uuid,text,text,jsonb) to authenticated;
