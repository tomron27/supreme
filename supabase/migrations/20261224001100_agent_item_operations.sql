begin;

-- New scopes are explicit. Existing keys retain their original add/restore/buy grants.
alter table supreme_private.api_credentials
  add column can_manage boolean not null default false,
  add column can_delete_history boolean not null default false;

create function public.supreme_create_scoped_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean,p_manage boolean,p_delete_history boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare minted jsonb;
begin
  if p_manage is null or p_delete_history is null then raise invalid_parameter_value; end if;
  minted:=public.supreme_create_api_token(p_list,p_label,p_write,p_share);
  update supreme_private.api_credentials c set can_manage=p_manage,can_delete_history=p_delete_history
    where c.id=(minted->>'id')::uuid and c.user_id=auth.uid();
  return minted;
end $$;
revoke all on function public.supreme_create_scoped_api_token(uuid,text,boolean,boolean,boolean,boolean) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.supreme_create_scoped_api_token(uuid,text,boolean,boolean,boolean,boolean) to authenticated;

create or replace function public.supreme_list_api_tokens()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'label',c.label,'listId',c.list_id,'listName',l.name,
    'canWrite',c.can_write,'canShare',c.can_share,'canManage',c.can_manage,'canDeleteHistory',c.can_delete_history,
    'expiresAt',c.expires_at) order by c.created_at desc),'[]'::jsonb)
  from supreme_private.api_credentials c left join public.grocery_members m on m.list_id=c.list_id and m.user_id=c.user_id
  left join public.grocery_lists l on l.id=m.list_id where c.user_id=auth.uid() and c.revoked_at is null and c.expires_at>now();
$$;

create function supreme_private.api_item_name(p_name text)
returns boolean language sql immutable strict set search_path=pg_catalog as $$
  select char_length(p_name) between 1 and 80 and p_name is nfc normalized and p_name !~ '[[:cntrl:]]'
    and p_name=btrim(p_name,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;
revoke all on function supreme_private.api_item_name(text) from public,anon,authenticated,supreme_api_gateway;

-- Called only by the narrow broker. The only authenticated subject is read from the key.
create function supreme_gateway.request_items(p_token_hash bytea,p_list uuid,p_operations jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare credential supreme_private.api_credentials%rowtype; bucket timestamptz:=date_trunc('minute',now());
  op jsonb; kind text; hit_count integer; n integer; qty numeric; payload jsonb; result jsonb:='[]'; final_revision jsonb;
  seen uuid[]:='{}'; op_id uuid; item_name text; allowed text[];
  uuid_format constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  bad_request constant jsonb:='{"status":400,"error":"invalid_request"}';
  denied constant jsonb:='{"status":403,"error":"permission_denied"}';
begin
  if p_token_hash is null or octet_length(p_token_hash)<>32 then return '{"status":401,"error":"invalid_token"}'; end if;
  select * into credential from supreme_private.api_credentials c where c.secret_hash=p_token_hash
    and c.revoked_at is null and c.expires_at>now() for share;
  if not found then return '{"status":401,"error":"invalid_token"}'; end if;
  if jsonb_typeof(p_operations) is distinct from 'array' or octet_length(p_operations::text)>8192 then return bad_request; end if;
  n:=jsonb_array_length(p_operations);
  if n<1 or n>16 then return bad_request; end if;
  -- Charge the batch by operation count against the same per-user rate bucket as v1.
  delete from supreme_private.api_owner_rate r where r.user_id=credential.user_id and r.minute<bucket-interval '2 minutes';
  insert into supreme_private.api_owner_rate as r(user_id,minute,used) values(credential.user_id,bucket,n)
    on conflict(user_id,minute) do update set used=r.used+n where r.used<=60-n returning used into hit_count;
  if hit_count is null then return '{"status":429,"error":"rate_limited"}'; end if;
  perform 1 from public.grocery_members m where m.list_id=credential.list_id and m.user_id=credential.user_id for share;
  if not found or p_list is distinct from credential.list_id then return '{"status":404,"error":"list_unavailable"}'; end if;
  -- Check every shape and permission before attempting any write.
  for op in select value from jsonb_array_elements(p_operations) loop
    if jsonb_typeof(op) is distinct from 'object' then return bad_request; end if;
    kind:=op->>'kind'; item_name:=op->>'name';
    if kind is null or kind not in ('add','buy','edit','edit_history','move','remove','undo','delete_history')
      or jsonb_typeof(op->'name') is distinct from 'string' or supreme_private.api_item_name(item_name) is distinct from true
      or coalesce((op->>'operationId') !~* uuid_format,true)
      or ((kind<>'add' or op?'generation') and coalesce((op->>'generation') !~* uuid_format,true)) then return bad_request; end if;
    op_id:=(op->>'operationId')::uuid;
    if op_id=any(seen) then return bad_request; end if;
    seen:=array_append(seen,op_id);
    allowed:=array['kind','name','operationId','generation'];
    if kind in ('edit','edit_history') then
      allowed:=allowed||array['quantity','unit','note','newName'];
      if op?'newName' and (jsonb_typeof(op->'newName') is distinct from 'string' or supreme_private.api_item_name(op->>'newName') is distinct from true) then return bad_request; end if;
      if jsonb_typeof(op->'quantity') is distinct from 'number' or jsonb_typeof(op->'note') is distinct from 'string'
        or length(op->>'note')>160 or (op->>'note') ~ '[[:cntrl:]]'
        or coalesce((op->>'unit') not in ('each','kg'),true) then return bad_request; end if;
      qty:=(op->>'quantity')::numeric;
      if qty>999 or ((op->>'unit')='each' and (qty<1 or trunc(qty)<>qty)) or ((op->>'unit')='kg' and (qty<.001 or round(qty,3)<>qty)) then return bad_request; end if;
    elsif kind='move' then
      allowed:=allowed||array['before','beforeGeneration'];
      if (op?'before') is distinct from (op?'beforeGeneration') then return bad_request; end if;
      if op?'before' and not (op->'before'='null'::jsonb and op->'beforeGeneration'='null'::jsonb) and (
        jsonb_typeof(op->'before') is distinct from 'string' or supreme_private.api_item_name(op->>'before') is distinct from true
        or coalesce((op->>'beforeGeneration') !~* uuid_format,true)) then return bad_request; end if;
    end if;
    if op-allowed<>'{}'::jsonb then return bad_request; end if;
    if (kind in ('add','buy') and not credential.can_write)
      or (kind in ('edit','edit_history','move','remove','undo') and not credential.can_manage)
      or (kind='delete_history' and not credential.can_delete_history) then return denied; end if;
  end loop;
  perform set_config('request.jwt.claim.sub',credential.user_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',credential.user_id)::text,true);
  begin
    -- One list lock for the entire batch; underlying UI function still checks membership and generations.
    perform 1 from public.grocery_lists l where l.id=credential.list_id for update;
    for op in select value from jsonb_array_elements(p_operations) loop
      kind:=op->>'kind'; item_name:=op->>'name'; op_id:=(op->>'operationId')::uuid;
      if kind='add' and not exists(select 1 from supreme_private.operation_receipts r where r.list_id=p_list and r.actor=credential.user_id and r.operation_id=op_id)
        and not (op?'generation') and not exists(select 1 from supreme_private.items i where i.list_id=p_list and i.name=item_name)
        and (select count(*) from supreme_private.items i where i.list_id=p_list)>=500 then
        raise sqlstate 'P5001';
      end if;
      payload:=supreme_private.apply_list(p_list,op_id,kind,item_name,(op->>'generation')::uuid,
        (op->>'quantity')::numeric,op->>'note',op->>'newName',coalesce(op->>'unit','each'),op->>'before',(op->>'beforeGeneration')::uuid);
      final_revision:=payload#>'{snapshot,revision}';
      result:=result||jsonb_build_array(jsonb_build_object('operationId',op_id,'applied',payload->'applied'));
    end loop;
  exception when insufficient_privilege then return denied;
    when invalid_parameter_value then return bad_request;
    when sqlstate 'P5001' then return '{"status":409,"error":"item_limit"}';
  end;
  return jsonb_build_object('status',200,'data',jsonb_build_object('results',result,'revision',final_revision));
end $$;
revoke all on function supreme_gateway.request_items(bytea,uuid,jsonb) from public,anon,authenticated,supreme_api_gateway;
grant execute on function supreme_gateway.request_items(bytea,uuid,jsonb) to supreme_api_gateway;
commit;
