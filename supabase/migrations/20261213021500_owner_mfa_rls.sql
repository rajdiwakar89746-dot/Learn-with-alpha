create or replace function public.owner_has_verified_mfa()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
    from auth.mfa_factors f
    where f.user_id = auth.uid()
      and f.status = 'verified'
  );
$$;

revoke all on function public.owner_has_verified_mfa() from public, anon;
grant execute on function public.owner_has_verified_mfa() to authenticated, service_role;

do $$
declare
  t record;
  policy_expr text := $expr$
    (
      lower(coalesce(auth.jwt()->>'email', '')) <> 'rajdiwakar89746@gmail.com'
      or not public.owner_has_verified_mfa()
      or (select auth.jwt()->>'aal') = 'aal2'
    )
  $expr$;
begin
  for t in
    select tablename
    from pg_tables
    where schemaname = 'public'
  loop
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public'
        and tablename = t.tablename
        and policyname = 'owner_mfa_if_enrolled'
    ) then
      execute format(
        'create policy owner_mfa_if_enrolled on public.%I as restrictive for all to authenticated using (%s) with check (%s)',
        t.tablename, policy_expr, policy_expr
      );
    end if;
  end loop;
end;
$$;

do $$
declare
  policy_expr text := $expr$
    (
      lower(coalesce(auth.jwt()->>'email', '')) <> 'rajdiwakar89746@gmail.com'
      or not public.owner_has_verified_mfa()
      or (select auth.jwt()->>'aal') = 'aal2'
    )
  $expr$;
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'owner_mfa_if_enrolled'
  ) then
    execute format(
      'create policy owner_mfa_if_enrolled on storage.objects as restrictive for all to authenticated using (%s) with check (%s)',
      policy_expr, policy_expr
    );
  end if;
end;
$$;
