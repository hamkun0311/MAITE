begin;

-- Prefer the standalone novel when the studio snapshot also contains it.
create function public.admin_list_account_novels(p_operator uuid, p_user uuid, p_page integer)
returns table(id uuid, title text, updated_at timestamptz, chapters integer)
language plpgsql security definer set search_path = public as $$
begin
  perform admin_assert_operator(p_operator);
  if p_page is null or p_page < 0 or p_page > 100000 then raise exception 'invalid_page'; end if;

  return query
  select d.id, d.title, d.updated_at, (d.payload #>> '{story,storyState,chapter}')::integer
  from documents d
  where d.user_id = p_user and d.deleted_at is null
    and (d.payload #>> '{story,storyState,chapter}') ~ '^[1-9][0-9]{0,3}$'
    and (d.kind = 'chapter' or (d.kind = 'studio' and not exists (
      select 1 from documents n
      where n.user_id = d.user_id and n.deleted_at is null and n.kind = 'chapter'
        and n.id::text = d.payload #>> '{story,documentId}'
        and (n.payload #>> '{story,storyState,chapter}') ~ '^[1-9][0-9]{0,3}$'
    )))
  order by d.updated_at desc, d.id desc
  limit 16 offset p_page * 15;
end $$;

revoke execute on function public.admin_list_account_novels(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_list_account_novels(uuid, uuid, integer) to service_role;

commit;
