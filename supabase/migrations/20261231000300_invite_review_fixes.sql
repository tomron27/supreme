begin;

-- Review fixes for the invite work: count distinct people rather than rows, keep
-- the two counts indexed, let an editor's link onboard like an owner's, and make
-- the cap hold even when two signups finish at the same moment.
alter table supreme_private.friend_invites add column if not exists used_by uuid references auth.users(id) on delete set null;
alter table supreme_private.list_invites add column if not exists signup_user uuid references auth.users(id) on delete set null;

create index if not exists friend_invites_issuer_idx on supreme_private.friend_invites(issuer);
create index if not exists list_invites_issued_by_idx on supreme_private.list_invites(issued_by);

-- One person is one join, even if their signup touched two links. Rows written
-- before used_by/signup_user existed still count once each.
create or replace function supreme_private.friend_invite_joins(p_issuer uuid)
returns integer language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select count(distinct f.used_by) from supreme_private.friend_invites f
            where f.issuer=p_issuer and f.used_by is not null),0)
       + coalesce((select count(*) from supreme_private.friend_invites f
            where f.issuer=p_issuer and f.used_at is not null and f.used_by is null),0)
       + coalesce((select count(distinct l.signup_user) from supreme_private.list_invites l
            where l.issued_by=p_issuer and l.signup_user is not null),0)
       + coalesce((select count(*) from supreme_private.list_invites l
            where l.issued_by=p_issuer and l.signup_at is not null and l.signup_user is null),0);
$$;
revoke all on function supreme_private.friend_invite_joins(uuid) from public,anon,authenticated;

create or replace function supreme_private.finish_friend_signup()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare address text:=lower(btrim(coalesce(new.email,''))); issuer uuid;
begin
  if new.raw_app_meta_data ->> 'provider' is distinct from 'google' or new.email is null then return new; end if;
  for issuer in
    update supreme_private.friend_invites i set used_at=now(),used_by=new.id,verified_address_key=null
      where i.used_at is null and i.expires_at>now()
        and i.verified_address_key=sha256(convert_to(i.code::text||':'||address,'UTF8'))
      returning i.issuer loop
    insert into supreme_private.list_creation_grants(user_id) values(new.id) on conflict do nothing;
    if not supreme_private.has_app_role(issuer,false) and supreme_private.friend_invite_joins(issuer)>10 then
      raise exception 'invite_cap_reached' using errcode='P0001';
    end if;
  end loop;
  for issuer in
    update supreme_private.list_invites li set signup_at=now(),signup_user=new.id
      where li.email=address and li.allow_signup and li.signup_at is null and li.revoked_at is null
      returning li.issued_by loop
    if not supreme_private.has_app_role(issuer,false) and supreme_private.friend_invite_joins(issuer)>10 then
      raise exception 'invite_cap_reached' using errcode='P0001';
    end if;
  end loop;
  return new;
end $$;
revoke all on function supreme_private.finish_friend_signup() from public,anon,authenticated;

-- An editor's share link may onboard too; the member role check inside
-- grocery_prepare_share_signup already covers owner and editor.
create or replace function public.supreme_invite_signup_available(p_code uuid,p_app_only boolean)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select case when p_app_only then exists (
      select 1 from supreme_private.app_invites a where a.code=p_code and a.consumed_at is null
        and a.expires_at>now() and supreme_private.has_app_role(a.issued_by,true))
    else exists (select 1 from supreme_private.list_invites i join public.grocery_members m
        on m.list_id=i.list_id and m.user_id=i.issued_by and m.role in ('owner','editor')
      where i.code=p_code and i.allow_signup and i.bearer_link and i.accepted_at is null
        and i.revoked_at is null and i.expires_at>now() and supreme_private.may_invite_more(i.issued_by)) end;
$$;
revoke all on function public.supreme_invite_signup_available(uuid,boolean) from public,anon,authenticated;
grant execute on function public.supreme_invite_signup_available(uuid,boolean) to anon;

commit;
