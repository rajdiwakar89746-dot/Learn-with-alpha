-- Keep the signup trigger callable only by PostgreSQL's trigger execution path.
revoke all on function public.alpha_create_scan_credits_for_new_user() from public, anon, authenticated;
