-- Alpha Strategy scan credits and independently verified Telegram membership.
create table if not exists public.alpha_scan_credits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  tokens_balance integer not null default 50 check (tokens_balance >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.alpha_scan_credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  delta integer not null,
  reason text not null,
  balance_after integer not null check (balance_after >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.alpha_telegram_user_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  telegram_user_id bigint not null unique,
  telegram_username text,
  linked_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.alpha_scan_credits enable row level security;
alter table public.alpha_scan_credit_ledger enable row level security;
alter table public.alpha_telegram_user_links enable row level security;

revoke all on public.alpha_scan_credits from anon, authenticated;
revoke all on public.alpha_scan_credit_ledger from anon, authenticated;
revoke all on public.alpha_telegram_user_links from anon, authenticated;
grant all on public.alpha_scan_credits to service_role;
grant all on public.alpha_scan_credit_ledger to service_role;
grant all on public.alpha_telegram_user_links to service_role;
grant usage, select on sequence public.alpha_scan_credit_ledger_id_seq to service_role;

create or replace function public.alpha_create_scan_credits_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.alpha_scan_credits(user_id, tokens_balance)
  values (new.id, 50)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists alpha_create_scan_credits_after_signup on auth.users;
create trigger alpha_create_scan_credits_after_signup
after insert on auth.users
for each row execute function public.alpha_create_scan_credits_for_new_user();

-- Existing accounts receive their one-time starter balance on first visit.
insert into public.alpha_scan_credits(user_id, tokens_balance)
select id, 50 from auth.users
on conflict (user_id) do nothing;

create or replace function public.alpha_consume_scan_tokens(p_user_id uuid, p_cost integer default 10)
returns table(consumed boolean, tokens_balance integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance integer;
begin
  if p_cost is null or p_cost < 1 or p_cost > 50 then
    raise exception 'Invalid scan token cost';
  end if;

  update public.alpha_scan_credits c
     set tokens_balance = c.tokens_balance - p_cost,
         updated_at = now()
   where c.user_id = p_user_id
     and c.tokens_balance >= p_cost
   returning c.tokens_balance into v_balance;

  if not found then
    select c.tokens_balance into v_balance
      from public.alpha_scan_credits c
     where c.user_id = p_user_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  insert into public.alpha_scan_credit_ledger(user_id, delta, reason, balance_after)
  values (p_user_id, -p_cost, 'manual_scan', v_balance);

  return query select true, v_balance;
end;
$$;

revoke all on function public.alpha_consume_scan_tokens(uuid, integer) from public, anon, authenticated;
grant execute on function public.alpha_consume_scan_tokens(uuid, integer) to service_role;

-- Trigger functions run through the trigger, not through the public RPC surface.
revoke all on function public.alpha_create_scan_credits_for_new_user() from public, anon, authenticated;
