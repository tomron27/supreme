begin;

-- Root connections hold the chosen scopes and, for older connections, their
-- original verifier. Setup grants issue new verifiers under the same root.
alter table supreme_private.api_credentials add column parent_id uuid
  references supreme_private.api_credentials(id) on delete cascade;
create index api_credentials_by_parent on supreme_private.api_credentials(parent_id) where parent_id is not null;

create table supreme_private.api_setup_links (
  connection_id uuid primary key references supreme_private.api_credentials(id) on delete cascade,
  code_hash bytea not null unique check (octet_length(code_hash)=32),
  expires_at timestamptz not null
);
alter table supreme_private.api_setup_links enable row level security;
revoke all on supreme_private.api_setup_links from public,anon,authenticated,supreme_api_gateway;

create or replace function public.supreme_create_api_token(p_list uuid,p_label text,p_write boolean,p_share boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); member_role text; token text; token_id uuid; expires timestamptz; label text:=btrim(p_label);
begin
  if label is null or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]'
    or p_write is null or p_share is null then raise invalid_parameter_value; end if;
  select m.role into member_role from public.grocery_members m where m.list_id=p_list and m.user_id=actor for share;
  if not found or (p_share and member_role<>'owner') then raise insufficient_privilege; end if;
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
    'expiresAt',c.expires_at) order by c.created_at desc),'[]'::jsonb)
  from supreme_private.api_credentials c left join public.grocery_members m on m.list_id=c.list_id and m.user_id=c.user_id
  left join public.grocery_lists l on l.id=m.list_id where c.user_id=auth.uid() and c.parent_id is null and c.revoked_at is null and c.expires_at>now();
$$;

create or replace function public.supreme_revoke_api_token(p_token_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
  update supreme_private.api_credentials c set revoked_at=now()
    where c.id=p_token_id and c.user_id=auth.uid() and c.parent_id is null and c.revoked_at is null;
  if not found then return false; end if;
  -- Issuance and redemption lock this root before changing the link/child rows.
  delete from supreme_private.api_setup_links s where s.connection_id=p_token_id;
  update supreme_private.api_credentials c set revoked_at=now() where c.parent_id=p_token_id and c.revoked_at is null;
  return true;
end $$;

create function public.supreme_issue_agent_setup(p_connection uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare c supreme_private.api_credentials%rowtype; setup_code text;
begin
  select * into c from supreme_private.api_credentials a where a.id=p_connection and a.user_id=auth.uid()
    and a.parent_id is null and a.revoked_at is null and a.expires_at>now() for update;
  if not found then raise insufficient_privilege; end if;
  perform 1 from public.grocery_members m where m.list_id=c.list_id and m.user_id=c.user_id for share;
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

create function public.supreme_create_agent_connection(p_list uuid,p_label text,p_write boolean,p_share boolean,p_manage boolean,p_delete_history boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare connection_id uuid;
begin
  -- Do not return the internally generated root key to a browser.
  connection_id:=(public.supreme_create_scoped_api_token(p_list,p_label,p_write,p_share,p_manage,p_delete_history)->>'id')::uuid;
  return jsonb_build_object('id',connection_id)||public.supreme_issue_agent_setup(connection_id);
end $$;
revoke all on function public.supreme_issue_agent_setup(uuid),public.supreme_create_agent_connection(uuid,text,boolean,boolean,boolean,boolean) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.supreme_issue_agent_setup(uuid),public.supreme_create_agent_connection(uuid,text,boolean,boolean,boolean,boolean) to authenticated;

-- The broker can exchange a valid setup verifier only. It cannot issue links,
-- revive connections, accept an arbitrary list/actor, or recover an existing key.
create function supreme_gateway.redeem_agent_setup(p_code_hash bytea)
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
  if not found then return denied; end if;
  -- Serialize with issue/revoke and recheck expiry and code after taking the lock.
  delete from supreme_private.api_setup_links s where s.connection_id=connection and s.code_hash=p_code_hash and s.expires_at>clock_timestamp();
  if not found then return denied; end if;
  if (select count(*) from supreme_private.api_credentials a where a.parent_id=c.id and a.revoked_at is null and a.expires_at>now())>=5 then return denied; end if;
  bearer:='sup_v1_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into supreme_private.api_credentials(parent_id,user_id,list_id,label,secret_hash,can_write,can_share,can_manage,can_delete_history,expires_at)
    values(c.id,c.user_id,c.list_id,c.label,sha256(convert_to(bearer,'UTF8')),c.can_write,c.can_share and actual_role='owner',c.can_manage,c.can_delete_history,c.expires_at);
  return jsonb_build_object('status',200,'data',jsonb_build_object('accessToken',bearer,'tokenType','Bearer','listId',c.list_id));
end $$;
revoke all on function supreme_gateway.redeem_agent_setup(bytea) from public,anon,authenticated,supreme_api_gateway;
grant execute on function supreme_gateway.redeem_agent_setup(bytea) to supreme_api_gateway;
commit;
