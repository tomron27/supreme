-- Keep the original snapshot RPC for older app builds. In one MVCC snapshot,
-- check membership, compare revisions, and serialize list data only if needed.
create function public.grocery_sync_for(p_list uuid, p_known_revision bigint default null, p_known_lists uuid[] default null)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select (case when l.revision = p_known_revision
    then jsonb_build_object('revision', l.revision)
    else jsonb_build_object('snapshot', supreme_private.read_list(l.id))
  end) || case when p_known_lists is not null and p_known_lists is distinct from array(
    select known.list_id from public.grocery_members known where known.user_id = m.user_id order by known.list_id
  ) then jsonb_build_object('directoryChanged', true) else '{}'::jsonb end
  from public.grocery_lists l
  join public.grocery_members m on m.list_id = l.id
  where l.id = p_list and m.user_id = auth.uid();
$$;
revoke all on function public.grocery_sync_for(uuid,bigint,uuid[]) from public, anon, authenticated;
grant execute on function public.grocery_sync_for(uuid,bigint,uuid[]) to authenticated;
