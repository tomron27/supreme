-- Rename against the exact bought entry the user confirmed. Keep ordinary edits
-- backward compatible and serialize the guarded replacement with normal list writes.
create or replace function public.grocery_replace_bought_for(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text,
  p_generation uuid, p_quantity numeric, p_note text, p_new_name text,
  p_unit text, p_bought_generation uuid
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_list uuid;
  v_receipt boolean;
  v_result jsonb;
begin
  select l.id into v_list from public.grocery_lists l
    join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor for update of l;
  if v_list is null then
    raise insufficient_privilege using message = 'No grocery list membership';
  end if;
  if p_operation_id is null or p_kind is null or p_kind not in ('edit','edit_history') or
     p_name is null or p_new_name is null or p_name=p_new_name or
     p_generation is null or p_bought_generation is null then
    raise invalid_parameter_value using message = 'Invalid bought replacement';
  end if;
  select r.applied into v_receipt from supreme_private.operation_receipts r
    where r.list_id=v_list and r.actor=v_actor and r.operation_id=p_operation_id;
  if found then
    return jsonb_build_object('applied',v_receipt,'snapshot',supreme_private.read_list(v_list));
  end if;
  if not exists(select 1 from supreme_private.items i where i.list_id=v_list and i.name=p_name
      and i.generation=p_generation and ((p_kind='edit' and i.active) or
      (p_kind='edit_history' and not i.active and i.last_bought is not null))) then
    return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(v_list));
  end if;
  delete from supreme_private.items i where i.list_id=v_list and i.name=p_new_name
    and i.generation=p_bought_generation and not i.active and i.last_bought is not null;
  if not found then
    return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(v_list));
  end if;
  -- The ordinary write validates input and keeps the source's rank and purchase
  -- history. An exception rolls back the target deletion as well as the edit.
  v_result := supreme_private.apply_list(v_list,p_operation_id,p_kind,p_name,p_generation,
    p_quantity,p_note,p_new_name,p_unit,null,null);
  if (v_result->>'applied')::boolean is distinct from true then
    raise check_violation using message = 'Bought replacement was not applied';
  end if;
  return v_result;
end;
$$;

revoke all on function public.grocery_replace_bought_for(uuid,uuid,text,text,uuid,numeric,text,text,text,uuid)
  from public, anon, authenticated;
grant execute on function public.grocery_replace_bought_for(uuid,uuid,text,text,uuid,numeric,text,text,text,uuid)
  to authenticated;
