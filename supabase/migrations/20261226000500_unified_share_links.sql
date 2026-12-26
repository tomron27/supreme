begin;

-- Old links were shared under a human-only promise. Only newly issued unified
-- links can enroll an agent. The management ID is not the bearer secret.
alter table supreme_private.list_invites
  add column agent_redeemable boolean not null default false,
  add column share_handle uuid unique,
  add constraint list_invite_agent_binding check (agent_redeemable = (share_handle is not null) and (not agent_redeemable or bearer_link));
alter table supreme_private.api_credentials add column from_share boolean not null default false;

create function supreme_private.issue_bearer_list_invite(p_list uuid,p_create boolean,p_role text,p_unified boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid:=auth.uid(); i supreme_private.list_invites%rowtype;
begin
  if p_create is null or p_unified is null or p_role is null or p_role not in ('editor','reader') then raise invalid_parameter_value; end if;
  if p_create then
    perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
      where l.id=p_list and m.user_id=actor and m.role in ('owner','editor') for update of l;
  else
    perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role in ('owner','editor');
  end if;
  if not found then raise insufficient_privilege using message='List editor required'; end if;
  select * into i from supreme_private.list_invites li where li.list_id=p_list and li.issued_by=actor and li.bearer_link and li.share_role=p_role
    and li.agent_redeemable=p_unified and (not p_unified or li.email is null)
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() order by li.created_at desc limit 1;
  if not found then
    if not p_create then return null; end if;
    delete from supreme_private.list_invites li where li.list_id=p_list and li.expires_at<=now()-interval '7 days';
    if (select count(*) from supreme_private.list_invites li where li.list_id=p_list and li.created_at>now()-interval '24 hours')>=20 then
      raise program_limit_exceeded using message='Daily invite limit reached';
    end if;
    insert into supreme_private.list_invites(list_id,email,issued_by,allow_signup,bearer_link,share_role,agent_redeemable,share_handle)
      values(p_list,null,actor,supreme_private.has_app_role(actor,true),true,p_role,p_unified,case when p_unified then gen_random_uuid() end) returning * into i;
  end if;
  return jsonb_build_object('code',i.code,'expiresAt',i.expires_at,'mayOnboard',i.allow_signup and supreme_private.has_app_role(actor,true),'role',i.share_role);
end $$;
revoke all on function supreme_private.issue_bearer_list_invite(uuid,boolean,text,boolean) from public,anon,authenticated,supreme_api_gateway;

create or replace function public.grocery_direct_share_link_for_role(p_list uuid,p_create boolean,p_role text)
returns jsonb language sql security definer set search_path=pg_catalog as $$
  select supreme_private.issue_bearer_list_invite(p_list,p_create,p_role,false);
$$;

create function public.grocery_unified_share_link(p_list uuid,p_role text)
returns jsonb language sql security definer set search_path=pg_catalog as $$
  select supreme_private.issue_bearer_list_invite(p_list,true,p_role,true);
$$;

create function public.grocery_share_controls(p_list uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid();
begin
  if not exists(select 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role in ('owner','editor')) then
    raise insufficient_privilege;
  end if;
  return jsonb_build_object('pending',coalesce((select jsonb_agg(jsonb_build_object(
    'id',i.share_handle,'role',i.share_role,'expiresAt',i.expires_at,'reserved',i.email is not null) order by i.created_at desc)
    from supreme_private.list_invites i where i.issued_by=actor and i.list_id=p_list and i.agent_redeemable
      and i.revoked_at is null and i.accepted_at is null and i.expires_at>now()),'[]'),
    'agents',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'role',a.access_role,'label',a.label,'createdAt',a.created_at,
      'fromShare',a.from_share,'limited',a.access_role='editor' and not a.can_export) order by a.created_at desc)
      from supreme_private.api_credentials a where a.user_id=actor and a.list_id=p_list and a.parent_id is null
        and a.revoked_at is null and a.expires_at>now()),'[]'));
end $$;

create function public.grocery_cancel_share_link(p_list uuid,p_handle uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid();
begin
  perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role in ('owner','editor') for share;
  if not found then raise insufficient_privilege; end if;
  update supreme_private.list_invites i set revoked_at=now(),email=null
    where i.list_id=p_list and i.issued_by=actor and i.share_handle=p_handle and i.agent_redeemable
      and i.revoked_at is null and i.accepted_at is null and i.expires_at>now();
  return found;
end $$;
revoke all on function public.grocery_unified_share_link(uuid,text),public.grocery_share_controls(uuid),public.grocery_cancel_share_link(uuid,uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function public.grocery_unified_share_link(uuid,text),public.grocery_share_controls(uuid),public.grocery_cancel_share_link(uuid,uuid) to authenticated;

-- The same locked invite row is used for a human acceptance and the agent
-- exchange. Reserving the link for a verified signup disables agent exchange.
create function supreme_gateway.redeem_share_link(p_code uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare i supreme_private.list_invites%rowtype; target uuid; credential jsonb; edit_access boolean;
  denied constant jsonb:='{"status":401,"error":"invalid_setup"}';
begin
  select li.list_id into target from supreme_private.list_invites li where li.code=p_code and li.agent_redeemable;
  if not found then return denied; end if;
  perform 1 from public.grocery_lists l where l.id=target for key share;
  if not found then return denied; end if;
  select * into i from supreme_private.list_invites li where li.code=p_code and li.list_id=target and li.bearer_link and li.agent_redeemable
    and li.accepted_at is null and li.email is null and li.revoked_at is null and li.expires_at>clock_timestamp() for update;
  if not found or i.share_role not in ('editor','reader') then return denied; end if;
  perform 1 from public.grocery_members m where m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor') for share;
  if not found then return denied; end if;
  perform set_config('request.jwt.claim.sub',i.issued_by::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',i.issued_by)::text,true);
  edit_access:=i.share_role='editor';
  begin
    credential:=public.supreme_create_scoped_api_token(i.list_id,'Supreme share link',edit_access,edit_access,edit_access,edit_access);
  exception when program_limit_exceeded then return '{"status":409,"error":"connection_limit"}';
    when insufficient_privilege then return denied;
  end;
  update supreme_private.api_credentials set can_export=edit_access,from_share=true where id=(credential->>'id')::uuid;
  update supreme_private.list_invites li set accepted_at=clock_timestamp() where li.code=i.code;
  return jsonb_build_object('status',200,'data',jsonb_build_object('accessToken',credential->>'token','tokenType','Bearer','listId',i.list_id,'role',i.share_role));
end $$;
revoke all on function supreme_gateway.redeem_share_link(uuid) from public,anon,authenticated,supreme_api_gateway;
grant execute on function supreme_gateway.redeem_share_link(uuid) to supreme_api_gateway;

commit;
