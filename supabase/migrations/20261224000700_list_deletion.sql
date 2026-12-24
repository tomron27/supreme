begin;

-- Losing a deleted list must not strand a previously admitted member.
-- These grants do not onboard accounts or provide access to other lists.
create table supreme_private.list_creation_grants (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table supreme_private.list_creation_grants enable row level security;
revoke all on supreme_private.list_creation_grants from public, anon, authenticated;

create function public.grocery_can_create_list()
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select exists(select 1 from public.grocery_members m where m.user_id = auth.uid())
    or exists(select 1 from supreme_private.list_creation_grants g where g.user_id = auth.uid());
$$;
revoke all on function public.grocery_can_create_list() from public, anon, authenticated;
grant execute on function public.grocery_can_create_list() to authenticated;

create or replace function public.grocery_create_list(p_name text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); new_id uuid; title text := btrim(p_name);
begin
  if actor is null or not public.grocery_can_create_list() then
    raise insufficient_privilege using message = 'List membership required';
  end if;
  if title is null or char_length(title) not between 1 and 60 or title ~ '[[:cntrl:]]' then
    raise invalid_parameter_value using message = 'Invalid list name';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 27004));
  if (select count(*) from public.grocery_members m where m.user_id = actor and m.role = 'owner') >= 20 then
    raise program_limit_exceeded using message = 'List limit reached';
  end if;
  insert into public.grocery_lists(name) values (title) returning id into new_id;
  insert into public.grocery_members(list_id,user_id,role) values (new_id,actor,'owner');
  return new_id;
end $$;

create function public.grocery_delete_list(p_list uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  -- Use the same list lock as item mutations and invitation creation.
  perform 1 from public.grocery_lists l join public.grocery_members m on m.list_id=l.id
    where l.id=p_list and m.user_id=auth.uid() and m.role='owner' for update of l;
  if not found then raise insufficient_privilege using message = 'List not available'; end if;
  insert into supreme_private.list_creation_grants(user_id)
    select m.user_id from public.grocery_members m where m.list_id=p_list order by m.user_id
    on conflict do nothing;
  delete from public.grocery_lists l where l.id=p_list;
  return found;
end $$;
revoke all on function public.grocery_delete_list(uuid) from public, anon, authenticated;
grant execute on function public.grocery_delete_list(uuid) to authenticated;
commit;
