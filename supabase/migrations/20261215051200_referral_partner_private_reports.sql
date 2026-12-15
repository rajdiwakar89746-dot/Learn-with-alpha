alter table public.referral_partners
  add column if not exists report_token_hash text unique;
