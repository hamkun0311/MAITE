create table public.character_policy_strikes (
  user_id uuid primary key references public.profiles on delete cascade,
  strike_count smallint not null check (strike_count between 0 and 4)
);
alter table public.character_policy_strikes enable row level security;
revoke all on public.character_policy_strikes from public, anon, authenticated;

create function public.finish_character_policy_rejection(p_user uuid, p_id uuid, p_result jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare job generation_jobs; strikes integer;
begin
  -- Serialize the count and balance updates with all other heart operations.
  perform 1 from wallets where user_id = p_user for update;
  if not found then raise exception 'invalid_account'; end if;
  select * into job from generation_jobs where id = p_id and user_id = p_user for update;
  if not found then raise exception 'invalid_job'; end if;
  if job.status <> 'reserved' then return; end if;
  if job.kind <> 'character' or job.settlement_version <> 2
    or job.held_bonus + job.held_transferable <> 50 then raise exception 'invalid_job'; end if;

  select strike_count into strikes from character_policy_strikes where user_id = p_user;
  strikes := coalesce(strikes, 0) + 1;
  if strikes = 5 then
    -- The job already holds the full charge, allocated bonus hearts first.
    update wallets set bonus = bonus - job.held_bonus, transferable = transferable - job.held_transferable
    where user_id = p_user;
    insert into heart_ledger(user_id, reference, bonus, transferable, reason)
    values (p_user, 'character-policy:' || p_id, -job.held_bonus, -job.held_transferable, 'character_policy_penalty');
    strikes := 0;
  end if;
  insert into character_policy_strikes(user_id, strike_count) values (p_user, strikes)
  on conflict (user_id) do update set strike_count = excluded.strike_count;
  perform public.finish_generation(p_user, p_id, p_result, null, false);
end $$;

revoke execute on function public.finish_character_policy_rejection(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.finish_character_policy_rejection(uuid, uuid, jsonb) to service_role;
