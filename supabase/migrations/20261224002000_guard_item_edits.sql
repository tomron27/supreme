-- A new entry point keeps compatibility with clients that send full-row edits.
-- Compare only the fields this editor changed, inside the same list lock as the write.
create function public.grocery_patch_item_for(
  p_list uuid, p_operation_id uuid, p_kind text, p_name text, p_generation uuid,
  p_patch jsonb, p_bought_generation uuid default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_item supreme_private.items%rowtype;
  v_receipt boolean;
  v_result jsonb;
  v_new_name text;
  v_quantity numeric;
  v_unit text;
  v_note text;
  v_measure jsonb;
  v_current_measure jsonb;
  v_note_change jsonb;
  v_conflict boolean := false;
begin
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=v_actor for update of l;
  if not found then raise insufficient_privilege using message='No grocery list membership'; end if;

  if p_operation_id is null or p_generation is null or p_name is null
    or p_kind is null or p_kind not in ('edit','edit_history')
    or jsonb_typeof(p_patch) is distinct from 'object' or p_patch='{}'::jsonb
    or octet_length(p_patch::text)>8192 or p_patch-array['name','note','measure','boughtBefore']<>'{}'::jsonb then
    raise invalid_parameter_value using message='Invalid grocery edit patch';
  end if;
  if p_patch?'name' and jsonb_typeof(p_patch->'name') is distinct from 'string' then
    raise invalid_parameter_value using message='Invalid grocery rename';
  end if;
  v_new_name := coalesce(p_patch->>'name',p_name);
  if (p_bought_generation is not null) <> (p_patch?'boughtBefore')
    or (p_bought_generation is not null and (v_new_name=p_name or
      jsonb_typeof(p_patch->'boughtBefore') is distinct from 'object')) then
    raise invalid_parameter_value using message='Invalid bought replacement';
  end if;
  if p_patch?'note' then
    v_note_change := p_patch->'note';
    if jsonb_typeof(v_note_change) is distinct from 'object' or v_note_change-array['before','after']<>'{}'::jsonb
      or jsonb_typeof(v_note_change->'before') is distinct from 'string'
      or jsonb_typeof(v_note_change->'after') is distinct from 'string'
      or char_length(v_note_change->>'after')>160 then
      raise invalid_parameter_value using message='Invalid grocery note change';
    end if;
  end if;
  if p_patch?'measure' then
    v_measure := p_patch->'measure';
    if jsonb_typeof(v_measure) is distinct from 'object' or v_measure-array['before','after']<>'{}'::jsonb
      or jsonb_typeof(v_measure->'before') is distinct from 'object'
      or jsonb_typeof(v_measure->'after') is distinct from 'object'
      or exists(select 1 from jsonb_each(v_measure) part where part.value-array['quantity','unit']<>'{}'::jsonb
        or jsonb_typeof(part.value->'quantity') is distinct from 'number'
        or coalesce(part.value->>'unit','') not in ('each','kg')) then
      raise invalid_parameter_value using message='Invalid grocery quantity change';
    end if;
  end if;

  select r.applied into v_receipt from supreme_private.operation_receipts r
    where r.list_id=p_list and r.actor=v_actor and r.operation_id=p_operation_id;
  if found then
    return jsonb_build_object('applied',v_receipt,'snapshot',supreme_private.read_list(p_list));
  end if;
  select * into v_item from supreme_private.items i where i.list_id=p_list and i.name=p_name;
  if not found or v_item.generation<>p_generation or (p_kind='edit' and not v_item.active)
    or (p_kind='edit_history' and (v_item.active or v_item.last_bought is null)) then
    v_conflict := true;
  else
    v_quantity := v_item.quantity;
    v_unit := v_item.unit;
    v_note := v_item.note;
    if v_note_change is not null then
      v_conflict := v_note<>v_note_change->>'before' and v_note<>v_note_change->>'after';
      v_note := v_note_change->>'after';
    end if;
    if v_measure is not null then
      v_current_measure := jsonb_build_object('quantity',v_quantity,'unit',v_unit);
      v_conflict := v_conflict or (v_current_measure<>v_measure->'before' and v_current_measure<>v_measure->'after');
      v_quantity := (v_measure->'after'->>'quantity')::numeric;
      v_unit := v_measure->'after'->>'unit';
    end if;
  end if;

  if not v_conflict and p_bought_generation is not null then
    -- The confirmation also predates any same-generation target edits.
    v_conflict := not exists(select 1 from supreme_private.items i where i.list_id=p_list and i.name=v_new_name
      and i.generation=p_bought_generation and not i.active and i.last_bought is not null
      and jsonb_build_object('quantity',i.quantity,'unit',i.unit,'note',i.note)=p_patch->'boughtBefore');
  end if;
  if not v_conflict then
    if p_bought_generation is null then
      return supreme_private.apply_list(p_list,p_operation_id,p_kind,p_name,p_generation,
        v_quantity,v_note,v_new_name,v_unit,null,null);
    end if;
    v_result := public.grocery_replace_bought_for(p_list,p_operation_id,p_kind,p_name,p_generation,
      v_quantity,v_note,v_new_name,v_unit,p_bought_generation);
    if (v_result->>'applied')::boolean is true then return v_result; end if;
  end if;
  -- A lost response may be retried after the row changes again. A rejected
  -- edit must never unexpectedly become eligible on that later retry.
  insert into supreme_private.operation_receipts(list_id,actor,operation_id,applied)
    values(p_list,v_actor,p_operation_id,false) on conflict do nothing;
  return jsonb_build_object('applied',false,'snapshot',supreme_private.read_list(p_list));
end;
$$;
revoke all on function public.grocery_patch_item_for(uuid,uuid,text,text,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.grocery_patch_item_for(uuid,uuid,text,text,uuid,jsonb,uuid) to authenticated;
