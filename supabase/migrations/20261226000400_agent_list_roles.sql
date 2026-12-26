begin;

-- The role describes the maximum authority of the agent, not its human's
-- membership. Keep legacy narrower flags and give new Editors the full grant.
alter table supreme_private.api_credentials
  add column can_export boolean not null default false,
  add column access_role text generated always as (
    case when can_write or can_share or can_manage or can_delete_history or can_export then 'editor' else 'reader' end
  ) stored;

create function public.supreme_create_agent_connection_for_role(p_list uuid,p_label text,p_role text default 'editor')
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare connection_id uuid; editable boolean := p_role='editor';
begin
  -- Keep a string role in the API so adding a role later doesn't require a new signature.
  if p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value; end if;
  connection_id:=(public.supreme_create_scoped_api_token(p_list,p_label,editable,editable,editable,editable)->>'id')::uuid;
  update supreme_private.api_credentials set can_export=editable where id=connection_id;
  return jsonb_build_object('id',connection_id,'role',p_role)||public.supreme_issue_agent_setup(connection_id);
end $$;
revoke all on function public.supreme_create_agent_connection_for_role(uuid,text,text) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.supreme_create_agent_connection_for_role(uuid,text,text) to authenticated;


create or replace function public.supreme_create_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); member_role text; token text; token_id uuid; expires timestamptz; label text:=btrim(p_label);
begin
  if label is null or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]'
    or p_write is null or p_share is null then raise invalid_parameter_value; end if;
  select m.role into member_role from public.grocery_members m where m.list_id=p_list and m.user_id=actor for share;
  if not found or member_role not in ('owner','editor') then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,27006));
  delete from supreme_private.api_credentials c where c.user_id=actor and c.parent_id is null and (c.expires_at<=now() or c.revoked_at is not null);
  if (select count(*) from supreme_private.api_credentials c where c.user_id=actor and c.parent_id is null)>=5 then raise program_limit_exceeded; end if;
  token:='sup_v1_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.api_credentials(user_id,list_id,label,secret_hash,can_write,can_share)
    values(actor,p_list,label,sha256(convert_to(token,'UTF8')),p_write,p_share) returning id,expires_at into token_id,expires;
  return jsonb_build_object('id',token_id,'token',token,'expiresAt',expires);
end $$;

create or replace function public.supreme_list_api_tokens()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'label',c.label,'listId',c.list_id,'listName',l.name,
    'canWrite',c.can_write,'canShare',c.can_share,'canManage',c.can_manage,'canDeleteHistory',c.can_delete_history,
    'canExport',c.can_export,'role',case when m.role='reader' or m.role is null then 'reader' else c.access_role end,'expiresAt',c.expires_at) order by c.created_at desc),'[]'::jsonb)
  from supreme_private.api_credentials c left join public.grocery_members m on m.list_id=c.list_id and m.user_id=c.user_id
  left join public.grocery_lists l on l.id=m.list_id where c.user_id=auth.uid() and c.parent_id is null and c.revoked_at is null and c.expires_at>now();
$$;

create or replace function public.supreme_issue_agent_setup(p_connection uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare c supreme_private.api_credentials%rowtype; setup_code text;
begin
  select * into c from supreme_private.api_credentials a where a.id=p_connection and a.user_id=auth.uid()
    and a.parent_id is null and a.revoked_at is null and a.expires_at>now() for update;
  if not found then raise insufficient_privilege; end if;
  perform 1 from public.grocery_members m where m.list_id=c.list_id and m.user_id=c.user_id and m.role in ('owner','editor') for share;
  if not found then raise insufficient_privilege; end if;
  if (select count(*) from supreme_private.api_credentials a where a.parent_id=c.id and a.revoked_at is null and a.expires_at>now())>=5 then
    raise program_limit_exceeded;
  end if;
  setup_code:='sup_setup_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.api_setup_links as s(connection_id,code_hash,expires_at)
    values(c.id,sha256(convert_to(setup_code,'UTF8')),clock_timestamp()+interval '5 minutes')
    on conflict(connection_id) do update set code_hash=excluded.code_hash,expires_at=excluded.expires_at;
  return jsonb_build_object('code',setup_code);
end $$;

create or replace function supreme_gateway.redeem_agent_setup(p_code_hash bytea)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare connection uuid; c supreme_private.api_credentials%rowtype; actual_role text; bearer text;
  denied constant jsonb:='{"status":401,"error":"invalid_setup"}';
begin
  if p_code_hash is null or octet_length(p_code_hash)<>32 then return denied; end if;
  select s.connection_id into connection from supreme_private.api_setup_links s
    where s.code_hash=p_code_hash and s.expires_at>clock_timestamp();
  if not found then return denied; end if;
  select * into c from supreme_private.api_credentials a where a.id=connection
    and a.parent_id is null and a.revoked_at is null and a.expires_at>now() for update;
  if not found then return denied; end if;
  select m.role into actual_role from public.grocery_members m where m.list_id=c.list_id and m.user_id=c.user_id for share;
  if not found or actual_role not in ('owner','editor') then return denied; end if;
  -- Serialize with issue/revoke and recheck expiry and code after taking the lock.
  delete from supreme_private.api_setup_links s where s.connection_id=connection and s.code_hash=p_code_hash and s.expires_at>clock_timestamp();
  if not found then return denied; end if;
  if (select count(*) from supreme_private.api_credentials a where a.parent_id=c.id and a.revoked_at is null and a.expires_at>now())>=5 then return denied; end if;
  bearer:='sup_v1_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.api_credentials(parent_id,user_id,list_id,label,secret_hash,can_write,can_share,can_manage,can_delete_history,can_export,expires_at)
    values(c.id,c.user_id,c.list_id,c.label,sha256(convert_to(bearer,'UTF8')),c.can_write,c.can_share,c.can_manage,c.can_delete_history,c.can_export,c.expires_at);
  return jsonb_build_object('status',200,'data',jsonb_build_object('accessToken',bearer,'tokenType','Bearer','listId',c.list_id,'role',c.access_role));
end $$;

create or replace function supreme_gateway.request(p_token_hash bytea,p_action text,p_list uuid,p_operation uuid,p_name text,p_generation uuid,p_email text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare credential supreme_private.api_credentials%rowtype; member_role text; hit_count integer; bucket timestamptz:=date_trunc('minute',now()); result jsonb; invite uuid;
begin
  if p_token_hash is null or octet_length(p_token_hash)<>32 then return '{"status":401,"error":"invalid_token"}'; end if;
  select * into credential from supreme_private.api_credentials c where c.secret_hash=p_token_hash
    and c.revoked_at is null and c.expires_at>now() for share;
  if not found then return '{"status":401,"error":"invalid_token"}'; end if;
  delete from supreme_private.api_owner_rate r where r.user_id=credential.user_id and r.minute<bucket-interval '2 minutes';
  insert into supreme_private.api_owner_rate as r(user_id,minute,used) values(credential.user_id,bucket,1)
    on conflict(user_id,minute) do update set used=r.used+1 where r.used<60 returning used into hit_count;
  if hit_count is null then return '{"status":429,"error":"rate_limited"}'; end if;
  select m.role into member_role from public.grocery_members m where m.list_id=credential.list_id and m.user_id=credential.user_id for share;
  if not found or (p_action<>'lists' and p_list is distinct from credential.list_id) then
    return '{"status":404,"error":"list_unavailable"}';
  end if;
  if p_action='lists' then
    select jsonb_build_object('lists',jsonb_build_array(jsonb_build_object('id',l.id,'name',l.name,'role',case when member_role='reader' then 'reader' else credential.access_role end)))
      into result from public.grocery_lists l where l.id=credential.list_id;
  elsif p_action='read' then result:=supreme_private.read_list(credential.list_id);
  elsif p_action='export' then
    if member_role not in ('owner','editor') or credential.access_role<>'editor' or not credential.can_export then
      return '{"status":403,"error":"permission_denied"}';
    end if;
    select jsonb_build_object('name',l.name,'list',supreme_private.read_list(l.id)) into result from public.grocery_lists l where l.id=credential.list_id;
  elsif p_action in ('add','buy','invite') then
    if member_role not in ('owner','editor') or credential.access_role<>'editor' or
      (p_action='invite' and not credential.can_share) or (p_action<>'invite' and not credential.can_write) then return '{"status":403,"error":"permission_denied"}'; end if;
    -- These functions also check the actor's live membership. A client never controls the subject.
    perform set_config('request.jwt.claim.sub',credential.user_id::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',credential.user_id)::text,true);
    begin
      if p_action='invite' then
        invite:=supreme_private.issue_list_invite_for_role(credential.list_id,p_email,true,coalesce(p_name,'editor'));
        result:=jsonb_build_object('invitationCode',invite);
      else
        if p_name is null or p_name ~ '[[:cntrl:]]' or p_operation is null or (p_action='buy' and p_generation is null) then
          return '{"status":400,"error":"invalid_request"}';
        end if;
        -- Match the same per-list serialization as browser mutations before a capacity check.
        perform 1 from public.grocery_lists l where l.id=credential.list_id for update;
        if p_action='add' and (select count(*) from supreme_private.items i where i.list_id=credential.list_id)>=500
          and not exists(select 1 from supreme_private.items i where i.list_id=credential.list_id and i.name=p_name) then
          return '{"status":409,"error":"item_limit"}';
        end if;
        result:=supreme_private.apply_list(credential.list_id,p_operation,p_action,p_name,p_generation);
        result:=jsonb_build_object('applied',(result->>'applied')::boolean,'revision',result#>'{snapshot,revision}');
      end if;
    exception when insufficient_privilege then return '{"status":403,"error":"permission_denied"}';
    when invalid_parameter_value then return '{"status":400,"error":"invalid_request"}';
    when program_limit_exceeded then return '{"status":429,"error":"rate_limited"}';
    end;
  else return '{"status":404,"error":"unknown_endpoint"}';
  end if;
  return jsonb_build_object('status',200,'data',result);
end $$;

create or replace function supreme_gateway.request_items(p_token_hash bytea,p_list uuid,p_operations jsonb)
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
  if credential.access_role<>'editor' or not exists (select 1 from public.grocery_members m where m.list_id=credential.list_id and m.user_id=credential.user_id and m.role in ('owner','editor')) then return denied; end if;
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

create or replace function supreme_gateway.import_items(p_token_hash bytea,p_list uuid,p_batch_id uuid,p_dry_run boolean,p_items jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare c supreme_private.api_credentials%rowtype; v_count int; v_used int; v_bucket timestamptz:=date_trunc('minute',clock_timestamp());
  v_hash bytea; prior supreme_private.api_import_receipts%rowtype; v_revision bigint; v_rank bigint;
  v_plan jsonb; v_result jsonb; v_new integer; v_existing integer; v_duplicates integer;
  bad_request constant jsonb:='{"status":400,"error":"invalid_request"}';
begin
  if p_token_hash is null or octet_length(p_token_hash)<>32 then return '{"status":401,"error":"invalid_token"}'; end if;
  select * into c from supreme_private.api_credentials k where k.secret_hash=p_token_hash and k.revoked_at is null and k.expires_at>now() for share;
  if not found then return '{"status":401,"error":"invalid_token"}'; end if;
  perform 1 from public.grocery_members m where m.list_id=c.list_id and m.user_id=c.user_id for share;
  if not found or p_list is distinct from c.list_id then return '{"status":404,"error":"list_unavailable"}'; end if;
  if c.access_role<>'editor' or not c.can_write or not exists (select 1 from public.grocery_members m where m.list_id=c.list_id and m.user_id=c.user_id and m.role in ('owner','editor')) then return '{"status":403,"error":"permission_denied"}'; end if;
  if p_batch_id is null or p_dry_run is null or jsonb_typeof(p_items) is distinct from 'array' or octet_length(p_items::text)>24576 then return bad_request; end if;
  v_count:=jsonb_array_length(p_items);
  if v_count not between 1 and 80 then return bad_request; end if;
  if exists(select 1 from jsonb_array_elements(p_items) o(item) where jsonb_typeof(item) is distinct from 'object') then return bad_request; end if;
  if exists(select 1 from jsonb_array_elements(p_items) o(item) where item-array['name','status']<>'{}'::jsonb
    or jsonb_typeof(item->'name') is distinct from 'string' or supreme_private.api_item_name(item->>'name') is distinct from true
    or coalesce(item->>'status' not in ('to_buy','bought','both'),true)) then return bad_request; end if;

  -- Serialize receipt accounting across this user's keys and lists. This is a
  -- separate budget from the normal 60 per minute inventory operations.
  perform pg_advisory_xact_lock(hashtextextended(c.user_id::text,27013));
  delete from supreme_private.api_import_rate q where q.user_id=c.user_id and q.minute<v_bucket-interval '2 minutes';
  insert into supreme_private.api_import_rate as q(user_id,minute,used) values(c.user_id,v_bucket,v_count)
    on conflict(user_id,minute) do update set used=q.used+v_count where q.used<=200-v_count returning used into v_used;
  if v_used is null then return '{"status":429,"error":"rate_limited"}'; end if;
  v_hash:=sha256(convert_to(p_items::text,'UTF8'));
  if not p_dry_run then
    delete from supreme_private.api_import_receipts r where r.user_id=c.user_id and r.created_at<=clock_timestamp()-interval '24 hours';
    select * into prior from supreme_private.api_import_receipts r where r.user_id=c.user_id and r.list_id=p_list and r.batch_id=p_batch_id;
    if found then
      if prior.request_hash<>v_hash then return '{"status":409,"error":"batch_conflict"}'; end if;
      return jsonb_build_object('status',200,'data',prior.result||jsonb_build_object('replayed',true));
    end if;
    if (select count(*) from supreme_private.api_import_receipts r where r.user_id=c.user_id)>=512 then
      return '{"status":409,"error":"import_receipt_limit"}';
    end if;
  end if;

  -- Share the app's per-list write lock. A concurrent edit/add cannot be
  -- overwritten between the existing-item check and the insert.
  select revision into v_revision from public.grocery_lists where id=p_list for update;
  if not found then return '{"status":404,"error":"list_unavailable"}'; end if;
  with raw as (
    select ord, item->>'name' name, item->>'status' status, supreme_private.api_import_key(item->>'name') k
    from jsonb_array_elements(p_items) with ordinality t(item,ord)
  ), grouped as (
    select min(ord) ord, (array_agg(name order by ord))[1] name, k,
      bool_or(status in ('to_buy','both')) active, bool_or(status in ('bought','both')) bought
    from raw group by k
  ), stored as (
    select distinct supreme_private.api_import_key(i.name) k from supreme_private.items i where i.list_id=p_list
  ) select jsonb_agg(jsonb_build_object('index',g.ord-1,'name',g.name,'status',case when g.active and g.bought then 'both' when g.active then 'to_buy' else 'bought' end,
      'existing',s.k is not null) order by g.ord), count(*) filter(where s.k is null),count(*) filter(where s.k is not null)
    into v_plan,v_new,v_existing from grouped g left join stored s on s.k=g.k;
  v_duplicates:=v_count-v_new-v_existing;
  if v_new>0 and (select count(*) from supreme_private.items i where i.list_id=p_list)+v_new>500 then
    return '{"status":409,"error":"item_limit"}';
  end if;
  if not p_dry_run and v_new>0 then
    select coalesce(max(i.active_rank),0) into v_rank from supreme_private.items i where i.list_id=p_list;
    with numbered as (
      select row->>'name' name, row->>'status' status, row_number() over(order by (row->>'index')::int) ord
      from jsonb_array_elements(v_plan) t(row) where not (row->>'existing')::boolean
    ), saved as (
      insert into supreme_private.items(list_id,name,active,removed,generation,quantity,note,unit,active_rank,last_bought)
      select p_list,n.name,n.status<>'bought',false,gen_random_uuid(),1,'','each',v_rank+v_new-n.ord+1,
        case when n.status in ('bought','both') then v_revision+n.ord end from numbered n
      returning list_id,name,last_bought
    ) insert into supreme_private.purchases(list_id,name,revision,quantity,note,unit)
      select s.list_id,s.name,s.last_bought,1,'','each' from saved s where s.last_bought is not null;
    v_revision:=v_revision+v_new;
    update public.grocery_lists set revision=v_revision where id=p_list;
  end if;
  v_result:=jsonb_build_object('batchId',p_batch_id,'dryRun',p_dry_run,'replayed',false,'revision',v_revision,
    'inserted',case when p_dry_run then 0 else v_new end,'wouldInsert',case when p_dry_run then v_new else 0 end,
    'existing',v_existing,'duplicates',v_duplicates,'items',v_plan);
  if not p_dry_run then insert into supreme_private.api_import_receipts(list_id,user_id,batch_id,request_hash,result)
    values(p_list,c.user_id,p_batch_id,v_hash,v_result); end if;
  return jsonb_build_object('status',200,'data',v_result);
end $$;

commit;
