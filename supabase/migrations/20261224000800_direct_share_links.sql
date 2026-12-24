begin;

-- Email-bound invitations continue to work. A direct link is a single-use
-- bearer invitation until the recipient uses it to prepare a Google signup.
alter table supreme_private.list_invites add column bearer_link boolean not null default false;

create function public.grocery_direct_share_link(p_list uuid, p_create boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid:=auth.uid(); i supreme_private.list_invites%rowtype;
begin
  if p_create is null then raise invalid_parameter_value; end if;
  if p_create then
    perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
      where l.id=p_list and m.user_id=actor and m.role='owner' for update of l;
  else
    perform 1 from public.grocery_members m where m.list_id=p_list and m.user_id=actor and m.role='owner';
  end if;
  if not found then raise insufficient_privilege using message='List owner required'; end if;
  select * into i from supreme_private.list_invites li where li.list_id=p_list and li.bearer_link
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() order by li.created_at desc limit 1;
  if not found then
    if not p_create then return null; end if;
    delete from supreme_private.list_invites li where li.list_id=p_list and li.expires_at<=now()-interval '7 days';
    if (select count(*) from supreme_private.list_invites li where li.list_id=p_list and li.created_at>now()-interval '24 hours')>=20 then
      raise program_limit_exceeded using message='Daily invite limit reached';
    end if;
    insert into supreme_private.list_invites(list_id,email,issued_by,allow_signup,bearer_link)
      values(p_list,null,actor,supreme_private.has_app_role(actor,true),true) returning * into i;
  end if;
  return jsonb_build_object('code',i.code,'expiresAt',i.expires_at,'mayOnboard',i.allow_signup and supreme_private.has_app_role(actor,true));
end $$;
revoke all on function public.grocery_direct_share_link(uuid,boolean) from public,anon,authenticated;
grant execute on function public.grocery_direct_share_link(uuid,boolean) to authenticated;

-- A visitor needs the unguessable link. No mail is sent and no account, slot,
-- or membership is created here. The existing Auth hook and cap still apply.
create function public.grocery_prepare_share_signup(p_code uuid,p_email text)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare address text:=lower(btrim(p_email)); i supreme_private.list_invites%rowtype;
begin
  if address is null or char_length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    return false;
  end if;
  select * into i from supreme_private.list_invites li where li.code=p_code and li.bearer_link and li.allow_signup
    and li.revoked_at is null and li.accepted_at is null and li.expires_at>now() for update;
  if not found or not supreme_private.has_app_role(i.issued_by,true)
    or not exists(select 1 from public.grocery_members m where m.list_id=i.list_id and m.user_id=i.issued_by and m.role='owner')
    or not exists(select 1 from supreme_private.account_capacity c where c.singleton and c.registered<c.account_limit)
    or (i.email is not null and i.email<>address) then return false; end if;
  if i.email is null then update supreme_private.list_invites set email=address where code=i.code; end if;
  return true;
end $$;
revoke all on function public.grocery_prepare_share_signup(uuid,text) from public,anon,authenticated;
grant execute on function public.grocery_prepare_share_signup(uuid,text) to anon;

create or replace function public.grocery_accept_invite(p_code uuid)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); address text; target uuid; i supreme_private.list_invites%rowtype;
begin
  select lower(btrim(u.email)) into address from auth.users u where u.id=actor and u.email_confirmed_at is not null;
  if address is null then raise insufficient_privilege using message='Invitation not available for this account'; end if;
  select li.list_id into target from supreme_private.list_invites li where li.code=p_code;
  perform 1 from public.grocery_lists l where l.id=target for key share;
  if not found then raise insufficient_privilege using message='Invitation not available for this account'; end if;
  select * into i from supreme_private.list_invites li where li.code=p_code and li.list_id=target
    and li.revoked_at is null and li.expires_at>now()
    and ((li.accepted_at is null and ((li.bearer_link and li.email is null) or li.email=address)) or li.accepted_by=actor) for update;
  if not found or not exists (select 1 from public.grocery_members m where m.list_id=target and m.role='owner'
    and (not i.bearer_link or m.user_id=i.issued_by)) then
    raise insufficient_privilege using message='Invitation not available for this account';
  end if;
  if i.accepted_at is null then
    -- The link creator reopening their own link must not use it up.
    if i.bearer_link and i.issued_by=actor then return target; end if;
    insert into public.grocery_members(list_id,user_id,role) values(target,actor,'editor') on conflict do nothing;
    update supreme_private.list_invites set accepted_at=now(),accepted_by=actor,email=null where code=i.code;
  elsif not exists(select 1 from public.grocery_members m where m.list_id=target and m.user_id=actor) then
    raise insufficient_privilege using message='Invitation not available for this account';
  end if;
  return target;
end $$;
commit;
