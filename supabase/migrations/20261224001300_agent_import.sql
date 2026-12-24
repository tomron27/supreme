begin;

create table supreme_private.api_import_rate (
  user_id uuid not null references auth.users(id) on delete cascade,
  minute timestamptz not null,
  used integer not null check (used between 1 and 200),
  primary key(user_id,minute)
);
create table supreme_private.api_import_receipts (
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  batch_id uuid not null,
  request_hash bytea not null check (octet_length(request_hash)=32),
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(list_id,user_id,batch_id)
);
create index api_import_receipts_by_user on supreme_private.api_import_receipts(user_id,created_at);
alter table supreme_private.api_import_rate enable row level security;
alter table supreme_private.api_import_receipts enable row level security;
revoke all on supreme_private.api_import_rate,supreme_private.api_import_receipts from public,anon,authenticated,supreme_api_gateway;

create function supreme_private.api_import_key(p_name text)
returns text language sql immutable strict set search_path=pg_catalog as $$
  select lower(regexp_replace(translate(p_name,U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000',repeat(' ',16)),' +',' ','g'));
$$;
revoke all on function supreme_private.api_import_key(text) from public,anon,authenticated,supreme_api_gateway;

create function supreme_gateway.import_items(p_token_hash bytea,p_list uuid,p_batch_id uuid,p_dry_run boolean,p_items jsonb)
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
  if not c.can_write then return '{"status":403,"error":"permission_denied"}'; end if;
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
    select coalesce(min(i.active_rank),0) into v_rank from supreme_private.items i where i.list_id=p_list;
    with numbered as (
      select row->>'name' name, row->>'status' status, row_number() over(order by (row->>'index')::int) ord
      from jsonb_array_elements(v_plan) t(row) where not (row->>'existing')::boolean
    ), saved as (
      insert into supreme_private.items(list_id,name,active,removed,generation,quantity,note,unit,active_rank,last_bought)
      select p_list,n.name,n.status<>'bought',false,gen_random_uuid(),1,'','each',v_rank-n.ord,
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
revoke all on function supreme_gateway.import_items(bytea,uuid,uuid,boolean,jsonb) from public,anon,authenticated,supreme_api_gateway;
grant execute on function supreme_gateway.import_items(bytea,uuid,uuid,boolean,jsonb) to supreme_api_gateway;
commit;
