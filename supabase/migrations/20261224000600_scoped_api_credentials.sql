begin;

-- Provision a password and enable LOGIN for this narrow role only in an approved environment.
create role supreme_api_gateway nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create table supreme_private.api_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  list_id uuid not null references public.grocery_lists(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 60),
  secret_hash bytea not null unique check (octet_length(secret_hash)=32),
  can_write boolean not null,
  can_share boolean not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '30 days',
  revoked_at timestamptz
);
create index api_credentials_by_user on supreme_private.api_credentials(user_id);
alter table supreme_private.api_credentials enable row level security;
revoke all on supreme_private.api_credentials from public, anon, authenticated, supreme_api_gateway;

create table supreme_private.api_owner_rate (
  user_id uuid not null references auth.users(id) on delete cascade,
  minute timestamptz not null,
  used integer not null check (used>0),
  primary key (user_id,minute)
);
alter table supreme_private.api_owner_rate enable row level security;
revoke all on supreme_private.api_owner_rate from public, anon, authenticated, supreme_api_gateway;

create function public.supreme_create_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); member_role text; token text; token_id uuid; expires timestamptz; label text:=btrim(p_label);
begin
  if label is null or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]'
    or p_write is null or p_share is null then raise invalid_parameter_value; end if;
  select m.role into member_role from public.grocery_members m where m.list_id=p_list and m.user_id=actor for share;
  if not found or (p_share and member_role<>'owner') then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,27006));
  delete from supreme_private.api_credentials c where c.user_id=actor and (c.expires_at<=now() or c.revoked_at is not null);
  if (select count(*) from supreme_private.api_credentials c where c.user_id=actor)>=5 then raise program_limit_exceeded; end if;
  token:='sup_v1_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.api_credentials(user_id,list_id,label,secret_hash,can_write,can_share)
    values(actor,p_list,label,sha256(convert_to(token,'UTF8')),p_write,p_share) returning id,expires_at into token_id,expires;
  return jsonb_build_object('id',token_id,'token',token,'expiresAt',expires);
end $$;

create function public.supreme_list_api_tokens()
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'label',c.label,'listId',c.list_id,'listName',l.name,
    'canWrite',c.can_write,'canShare',c.can_share,'expiresAt',c.expires_at) order by c.created_at desc),'[]'::jsonb)
  from supreme_private.api_credentials c left join public.grocery_members m on m.list_id=c.list_id and m.user_id=c.user_id
  left join public.grocery_lists l on l.id=m.list_id where c.user_id=auth.uid() and c.revoked_at is null and c.expires_at>now();
$$;
create function public.supreme_revoke_api_token(p_token_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
  update supreme_private.api_credentials c set revoked_at=now() where c.id=p_token_id and c.user_id=auth.uid() and c.revoked_at is null;
  return found;
end $$;
revoke all on function public.supreme_create_api_token(uuid,text,boolean,boolean),public.supreme_list_api_tokens(),public.supreme_revoke_api_token(uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.supreme_create_api_token(uuid,text,boolean,boolean),public.supreme_list_api_tokens(),public.supreme_revoke_api_token(uuid) to authenticated;

-- Called only by the dedicated broker. It cannot select tables or mint a token. This is not a PostgREST RPC.
create schema supreme_gateway;
revoke all on schema supreme_gateway from public,anon,authenticated;
grant usage on schema supreme_gateway to supreme_api_gateway;
create function supreme_gateway.request(p_token_hash bytea,p_action text,p_list uuid,p_operation uuid,p_name text,p_generation uuid,p_email text)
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
    select jsonb_build_object('lists',jsonb_build_array(jsonb_build_object('id',l.id,'name',l.name,'role',member_role)))
      into result from public.grocery_lists l where l.id=credential.list_id;
  elsif p_action='read' then result:=supreme_private.read_list(credential.list_id);
  elsif p_action in ('add','buy','invite') then
    if p_action='invite' and (not credential.can_share or member_role<>'owner') or
      p_action<>'invite' and not credential.can_write then return '{"status":403,"error":"permission_denied"}'; end if;
    -- These functions also check the actor's live membership. A client never controls the subject.
    perform set_config('request.jwt.claim.sub',credential.user_id::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',credential.user_id)::text,true);
    begin
      if p_action='invite' then
        invite:=supreme_private.issue_list_invite(credential.list_id,p_email,true);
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
revoke all on function supreme_gateway.request(bytea,text,uuid,uuid,text,uuid,text) from public,anon,authenticated,supreme_api_gateway;
grant execute on function supreme_gateway.request(bytea,text,uuid,uuid,text,uuid,text) to supreme_api_gateway;
commit;
