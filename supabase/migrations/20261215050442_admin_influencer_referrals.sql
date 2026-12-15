alter table public.course_payments add column if not exists referral_code text;

create table if not exists public.referral_partners (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 120),
  email text,
  code text not null unique check (code ~ '^[A-Z0-9_-]{4,32}$'),
  commission_rate numeric(5,2) not null default 40.00 check (commission_rate > 0 and commission_rate <= 100),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.referral_clicks (
  id bigint generated always as identity primary key,
  partner_id uuid not null references public.referral_partners(id) on delete restrict,
  code text not null, referrer text, user_agent text, clicked_at timestamptz not null default now()
);
create table if not exists public.referral_conversions (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.referral_partners(id) on delete restrict,
  course_payment_id uuid not null unique references public.course_payments(id) on delete restrict,
  provider_payment_id text not null unique,
  user_id uuid not null references auth.users(id) on delete restrict,
  course_id uuid not null references public.courses(id) on delete restrict,
  amount_paise integer not null check (amount_paise > 0),
  commission_rate numeric(5,2) not null check (commission_rate > 0 and commission_rate <= 100),
  commission_paise integer not null check (commission_paise >= 0),
  status text not null default 'pending' check (status in ('pending','approved','paid','void')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists referral_clicks_partner_clicked_idx on public.referral_clicks(partner_id, clicked_at desc);
create index if not exists referral_conversions_partner_created_idx on public.referral_conversions(partner_id, created_at desc);
alter table public.referral_partners enable row level security;
alter table public.referral_clicks enable row level security;
alter table public.referral_conversions enable row level security;
drop policy if exists referral_partners_owner_all on public.referral_partners;
create policy referral_partners_owner_all on public.referral_partners for all to authenticated
using (lower(coalesce((select auth.jwt()->>'email'),''))='rajdiwakar89746@gmail.com' and (not public.owner_has_verified_mfa() or (select auth.jwt()->>'aal')='aal2'))
with check (lower(coalesce((select auth.jwt()->>'email'),''))='rajdiwakar89746@gmail.com' and (not public.owner_has_verified_mfa() or (select auth.jwt()->>'aal')='aal2'));
drop policy if exists referral_clicks_owner_read on public.referral_clicks;
create policy referral_clicks_owner_read on public.referral_clicks for select to authenticated
using (lower(coalesce((select auth.jwt()->>'email'),''))='rajdiwakar89746@gmail.com' and (not public.owner_has_verified_mfa() or (select auth.jwt()->>'aal')='aal2'));
drop policy if exists referral_conversions_owner_read on public.referral_conversions;
create policy referral_conversions_owner_read on public.referral_conversions for select to authenticated
using (lower(coalesce((select auth.jwt()->>'email'),''))='rajdiwakar89746@gmail.com' and (not public.owner_has_verified_mfa() or (select auth.jwt()->>'aal')='aal2'));
revoke all on public.referral_partners, public.referral_clicks, public.referral_conversions from anon;
grant select,insert,update,delete on public.referral_partners to authenticated;
grant select on public.referral_clicks, public.referral_conversions to authenticated;
grant all on public.referral_partners, public.referral_clicks, public.referral_conversions to service_role;
