begin;

create index heart_ledger_user_id_entry_idx on public.heart_ledger(user_id, id desc);

create function public.register_purchased_character(p_order public.store_orders)
returns void language sql security definer set search_path = public as $$
  insert into documents(id, user_id, title, kind, payload)
  select p_order.id, p_order.buyer_id, btrim(l.content->'profile'->>'name'), 'studio',
    jsonb_build_object(
      'version', 1, 'id', p_order.id,
      'art', jsonb_strip_nulls(jsonb_build_object(
        'title', btrim(l.content->'profile'->>'name'), 'summary', '구매한 캐릭터', 'prompt', '', 'style', 'neutral',
        'description', coalesce(nullif(l.content->>'description', ''), l.content->'profile'->>'concept'),
        'profile', l.content->'profile', 'renderStyle', l.content->'renderStyle',
        'width', 0, 'height', 0, 'listingId', l.id
      )),
      'chat', '{"committed":[],"input":"","started":false}'::jsonb,
      'story', '{"committed":[],"input":"","started":false}'::jsonb,
      'timeline', '{"revision":0,"scene":[],"participants":[],"relationships":[],"promises":[]}'::jsonb,
      'gallery', '[]'::jsonb, 'backgrounds', '{}'::jsonb
    )
  from store_listings l
  where l.id = p_order.listing_id and l.kind = 'character' and l.storage_path is not null
    and length(btrim(l.content->'profile'->>'name')) between 1 and 80
    and not exists (
      select 1 from documents d where d.user_id = p_order.buyer_id and d.kind in ('studio', 'character')
        and d.payload->'art'->>'listingId' = l.id::text
    );
$$;

create function public.register_purchased_character_on_order()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.register_purchased_character(new);
  return null;
end $$;

create trigger store_order_registers_character
after insert on public.store_orders for each row
execute function public.register_purchased_character_on_order();

-- Existing imports (including deleted ones) keep their original document and history.
select public.register_purchased_character(o)
from public.store_orders o join public.store_listings l on l.id = o.listing_id and l.kind = 'character';

revoke execute on function public.register_purchased_character(public.store_orders),
  public.register_purchased_character_on_order() from public, anon, authenticated;

commit;
