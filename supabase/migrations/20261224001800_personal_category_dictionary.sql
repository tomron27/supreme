-- Overrides belong to an account, not a shared list. The base dictionary ships with the app.
create table public.grocery_category_overrides (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  item_key text not null check (char_length(item_key) between 1 and 80 and item_key is nfc normalized and item_key=lower(item_key) and item_key=btrim(item_key) and item_key !~ '[[:cntrl:]]'),
  item_name text not null check (char_length(item_name) between 1 and 80 and item_name is nfc normalized and item_name=btrim(item_name) and item_name !~ '[[:cntrl:]]'),
  category text not null check (category in ('produce','bakery','dairy','meat','pantry','frozen','snacks','drinks','cleaning','care','baby','pets','unknown')),
  primary key (user_id,item_key)
);
alter table public.grocery_category_overrides enable row level security;
revoke all on public.grocery_category_overrides from public, anon, authenticated;
grant select, insert, update, delete on public.grocery_category_overrides to authenticated;
create policy grocery_category_own on public.grocery_category_overrides to authenticated
  using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);

create function public.grocery_my_categories()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('key',item_key,'name',item_name,'category',category) order by item_key),'[]'::jsonb)
  from public.grocery_category_overrides where user_id=(select auth.uid());
$$;
create function public.grocery_set_my_category(p_key text,p_name text,p_category text)
returns void language plpgsql security invoker set search_path=pg_catalog as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_category is null then
    delete from public.grocery_category_overrides where user_id=auth.uid() and item_key=p_key;
  else
    insert into public.grocery_category_overrides(item_key,item_name,category) values(p_key,p_name,p_category)
      on conflict(user_id,item_key) do update set item_name=excluded.item_name,category=excluded.category;
  end if;
end;
$$;
revoke all on function public.grocery_my_categories(),public.grocery_set_my_category(text,text,text) from public, anon, authenticated;
grant execute on function public.grocery_my_categories(),public.grocery_set_my_category(text,text,text) to authenticated;
