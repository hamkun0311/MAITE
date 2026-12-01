begin;

create table public.administrators (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.administrators enable row level security;
revoke all on public.administrators from public, anon, authenticated;
grant select on public.administrators to service_role;

-- Migrate the previously configured operator once. Roles are keyed to account IDs.
insert into public.administrators(user_id)
select id from auth.users
where lower(email) = 'ohs999999@gmail.com' and email_confirmed_at is not null;

create table public.admin_actions (
  id uuid primary key,
  operator_id uuid not null,
  target_id uuid not null,
  action text not null check (action in ('grant_hearts', 'delete_account', 'stop_sale')),
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from public, anon, authenticated;

create function public.admin_assert_operator(p_operator uuid) returns void
language plpgsql set search_path = public as $$
begin
  perform 1 from administrators where user_id = p_operator for key share;
  if not found then raise exception 'admin_required'; end if;
end $$;

create function public.admin_find_account(p_operator uuid, p_id uuid, p_email text)
returns table(id uuid, email text, display_name text, created_at timestamptz,
  transferable integer, bonus integer, free_chats integer)
language plpgsql security definer set search_path = public as $$
begin
  perform admin_assert_operator(p_operator);
  return query
  select u.id, u.email::text, coalesce(nullif(u.raw_user_meta_data->'maite_profile'->>'nickname', ''), p.display_name),
    u.created_at, w.transferable, w.bonus, w.free_chats
  from auth.users u join profiles p on p.id = u.id join wallets w on w.user_id = u.id
  where (p_id is not null and u.id = p_id) or (p_id is null and lower(u.email) = lower(p_email));
end $$;

create function public.admin_grant_hearts(p_operator uuid, p_id uuid, p_user uuid, p_kind text, p_amount integer, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare
  grant_details jsonb := jsonb_build_object('kind', p_kind, 'amount', p_amount, 'note', p_note);
begin
  perform admin_assert_operator(p_operator);
  if p_kind is null or p_kind not in ('bonus', 'transferable')
    or p_amount is null or p_amount not between 1 and 1000000
    or p_note is null or char_length(btrim(p_note)) not between 1 and 500 then
    raise exception 'invalid_heart_grant';
  end if;

  insert into admin_actions(id, operator_id, target_id, action, details)
  values(p_id, p_operator, p_user, 'grant_hearts', grant_details) on conflict (id) do nothing;
  if not found then
    if exists(select 1 from admin_actions where id = p_id and operator_id = p_operator
        and target_id = p_user and action = 'grant_hearts' and details = grant_details) then return; end if;
    raise exception 'admin_request_conflict';
  end if;

  update wallets set bonus = bonus + case when p_kind = 'bonus' then p_amount else 0 end,
    transferable = transferable + case when p_kind = 'transferable' then p_amount else 0 end
  where user_id = p_user;
  if not found then raise exception 'admin_account_not_found'; end if;
  insert into heart_ledger(user_id, reference, bonus, transferable, reason)
  values(p_user, 'admin-grant:' || p_id, case when p_kind = 'bonus' then p_amount else 0 end,
    case when p_kind = 'transferable' then p_amount else 0 end, 'admin_grant');
end $$;

alter table public.store_listings add column moderated_at timestamptz;
alter table public.store_listings add constraint moderated_sale_inactive check (moderated_at is null or not active);

create function public.sale_source_keys(p_kind text, p_content jsonb) returns text[]
language sql immutable set search_path = public as $$
  select case when p_kind = 'chapter' then
    array_remove(array['novel:' || (p_content->'novel'->>'id')], null)
  else array_remove(array['document:' || (p_content->>'sourceDocumentId'), 'image:' || (p_content->>'imageJobId')], null) end;
$$;

create function public.enforce_moderated_sale() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.active or tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('maite-sale:' || new.seller_id, 0));
    if new.moderated_at is not null or exists (
      select 1 from store_listings s where s.seller_id = new.seller_id and s.kind = new.kind
        and s.moderated_at is not null
        and sale_source_keys(s.kind, s.content) && sale_source_keys(new.kind, new.content)
    ) then raise exception 'sale_moderated' using errcode = '23514'; end if;
  end if;
  return new;
end $$;
create index store_listings_moderated_seller on public.store_listings(seller_id, kind) where moderated_at is not null;
create trigger enforce_moderated_sale before insert or update of active, content on public.store_listings
for each row execute function public.enforce_moderated_sale();

create function public.admin_stop_sale(p_operator uuid, p_listing uuid, p_kind text) returns integer
language plpgsql security definer set search_path = public as $$
declare selected store_listings; changed integer; stopped_at timestamptz := clock_timestamp();
begin
  perform admin_assert_operator(p_operator);
  select * into selected from store_listings where id = p_listing and kind = p_kind;
  if not found or selected.seller_id is null then raise exception 'admin_listing_not_found'; end if;
  perform pg_advisory_xact_lock(hashtextextended('maite-sale:' || selected.seller_id, 0));
  update store_listings s set active = false, moderated_at = stopped_at
  where s.seller_id = selected.seller_id and s.kind = selected.kind and s.moderated_at is null
    and (s.id = selected.id or sale_source_keys(s.kind, s.content) && sale_source_keys(selected.kind, selected.content));
  get diagnostics changed = row_count;
  if changed > 0 then
    insert into admin_actions(id, operator_id, target_id, action, details)
    values(gen_random_uuid(), p_operator, p_listing, 'stop_sale', jsonb_build_object('kind', p_kind, 'count', changed));
  end if;
  return changed;
end $$;

-- Keep purchased listings and terminal settlement records independent of an erased account.
alter table public.store_listings alter column seller_id drop not null,
  drop constraint store_listings_seller_id_fkey,
  add constraint store_listings_seller_id_fkey foreign key (seller_id) references public.profiles(id) on delete set null,
  add constraint active_sale_has_seller check (not active or seller_id is not null);
alter table public.store_orders alter column seller_id drop not null,
  drop constraint store_orders_seller_id_fkey,
  add constraint store_orders_seller_id_fkey foreign key (seller_id) references public.profiles(id) on delete set null;
alter table public.content_reports
  drop constraint content_reports_job_id_fkey,
  add constraint content_reports_job_id_fkey foreign key (job_id) references public.generation_jobs(id) on delete set null,
  drop constraint content_reports_listing_id_fkey,
  add constraint content_reports_listing_id_fkey foreign key (listing_id) references public.store_listings(id) on delete set null;
alter table public.heart_settlements
  alter column user_id drop not null,
  alter column bank drop not null,
  alter column account_holder drop not null,
  alter column account_number drop not null,
  drop constraint heart_settlements_user_id_fkey,
  add constraint heart_settlements_user_id_fkey foreign key (user_id) references auth.users(id) on delete set null,
  drop constraint heart_settlements_completed_by_fkey,
  add constraint heart_settlements_completed_by_fkey foreign key (completed_by) references auth.users(id) on delete set null,
  drop constraint heart_settlements_completion_consistent,
  add constraint heart_settlements_completion_consistent check (
    (completed_by is null or completed_at is not null) and (completed_at is null or cancelled_at is null)
  ),
  add constraint heart_settlements_account_details check (
    (user_id is not null and bank is not null and account_holder is not null and account_number is not null)
    or (user_id is null and bank is null and account_holder is null and account_number is null
      and (completed_at is not null or cancelled_at is not null))
  );

create function public.admin_delete_account(p_operator uuid, p_user uuid, p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare account_email text;
begin
  perform admin_assert_operator(p_operator);
  if p_operator = p_user or exists(select 1 from administrators where user_id = p_user) then
    raise exception 'admin_account_protected';
  end if;
  select email into account_email from auth.users where id = p_user for update;
  if not found then
    if exists(select 1 from admin_actions where target_id = p_user and action = 'delete_account') then return; end if;
    raise exception 'admin_account_not_found';
  end if;
  if account_email is null or lower(account_email) is distinct from lower(p_email) then raise exception 'admin_email_mismatch'; end if;

  -- Stop new publications and purchases before detaching the seller.
  perform pg_advisory_xact_lock(hashtextextended('maite-sale:' || p_user, 0));
  update store_listings set active = false, content = content || '{"authorNickname":"탈퇴한 사용자"}'::jsonb
    where seller_id = p_user;
  perform 1 from wallets where user_id = p_user for update;
  if exists(select 1 from heart_settlements where user_id = p_user and completed_at is null and cancelled_at is null) then
    raise exception 'admin_settlement_pending';
  end if;
  if exists(select 1 from administrators where user_id = p_user) then raise exception 'admin_account_protected'; end if;

  update heart_settlements set user_id = null, bank = null, account_holder = null, account_number = null where user_id = p_user;
  delete from store_listings s where s.seller_id = p_user
    and not exists(select 1 from store_orders o where o.listing_id = s.id and o.buyer_id <> p_user);
  delete from auth.users where id = p_user;
  insert into admin_actions(id, operator_id, target_id, action)
  values(gen_random_uuid(), p_operator, p_user, 'delete_account');
end $$;

revoke execute on function public.admin_assert_operator(uuid),
  public.admin_find_account(uuid, uuid, text),
  public.admin_grant_hearts(uuid, uuid, uuid, text, integer, text),
  public.admin_stop_sale(uuid, uuid, text),
  public.admin_delete_account(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_find_account(uuid, uuid, text),
  public.admin_grant_hearts(uuid, uuid, uuid, text, integer, text),
  public.admin_stop_sale(uuid, uuid, text),
  public.admin_delete_account(uuid, uuid, text) to service_role;

commit;
