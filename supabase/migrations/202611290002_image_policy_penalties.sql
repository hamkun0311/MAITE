alter table public.character_policy_strikes rename to image_policy_strikes;
alter table public.image_policy_strikes
  add column pending_hearts bigint not null default 0 check (pending_hearts >= 0);

create function public.collect_image_policy_penalty(p_user uuid, p_reference text)
returns void language plpgsql security definer set search_path = public as $$
declare balance wallets; due bigint; held_bonus bigint; held_transferable bigint; bonus_charge integer; transferable_charge integer;
begin
  select * into balance from wallets where user_id = p_user for update;
  if not found then return; end if;
  select pending_hearts into due from image_policy_strikes where user_id = p_user;
  if coalesce(due, 0) = 0 then return; end if;

  select coalesce(sum(j.held_bonus), 0), coalesce(sum(j.held_transferable), 0)
  into held_bonus, held_transferable
  from generation_jobs j where j.user_id = p_user and j.status = 'reserved' and j.settlement_version = 2;
  bonus_charge := least(due, greatest(balance.bonus - held_bonus, 0));
  transferable_charge := least(due - bonus_charge, greatest(balance.transferable - held_transferable, 0));
  if bonus_charge = 0 and transferable_charge = 0 then return; end if;

  update image_policy_strikes set pending_hearts = pending_hearts - bonus_charge - transferable_charge where user_id = p_user;
  update wallets set bonus = bonus - bonus_charge, transferable = transferable - transferable_charge where user_id = p_user;
  insert into heart_ledger(user_id, reference, bonus, transferable, reason)
  values (p_user, p_reference, -bonus_charge, -transferable_charge, 'image_policy_penalty');
end $$;

create function public.finish_image_policy_rejection(p_user uuid, p_id uuid, p_result jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare job generation_jobs;
begin
  perform 1 from wallets where user_id = p_user for update;
  if not found then raise exception 'invalid_account'; end if;
  select * into job from generation_jobs where id = p_id and user_id = p_user for update;
  if not found then raise exception 'invalid_job'; end if;
  if job.status <> 'reserved' then return; end if;
  if job.kind not in ('character', 'outfit', 'illustration') or job.settlement_version <> 2 then
    raise exception 'invalid_job';
  end if;

  insert into image_policy_strikes(user_id, strike_count) values (p_user, 1)
  on conflict (user_id) do update set
    strike_count = (image_policy_strikes.strike_count + 1) % 5,
    pending_hearts = image_policy_strikes.pending_hearts + case when image_policy_strikes.strike_count = 4 then 50 else 0 end;
  perform public.finish_generation(p_user, p_id, p_result, null, false);
  perform public.collect_image_policy_penalty(p_user, 'image-policy:' || p_id);
end $$;

-- Keep the earlier API callable while servers are rolling forward.
create or replace function public.finish_character_policy_rejection(p_user uuid, p_id uuid, p_result jsonb)
returns void language sql security definer set search_path = public as $$
  select public.finish_image_policy_rejection(p_user, p_id, p_result);
$$;

create function public.collect_image_policy_penalty_on_credit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.collect_image_policy_penalty(new.user_id, 'image-policy-credit:' || gen_random_uuid());
  return null;
end $$;

create trigger wallet_collects_pending_image_policy_penalty
after update of bonus, transferable on public.wallets for each row
when ((new.bonus::bigint + new.transferable) > (old.bonus::bigint + old.transferable))
execute function public.collect_image_policy_penalty_on_credit();

revoke execute on function public.collect_image_policy_penalty(uuid, text),
  public.collect_image_policy_penalty_on_credit(),
  public.finish_image_policy_rejection(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.finish_image_policy_rejection(uuid, uuid, jsonb) to service_role;
