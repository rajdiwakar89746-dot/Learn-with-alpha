create table if not exists private.api_rate_limits (
  key_hash text primary key check (key_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz not null,
  request_count integer not null check (request_count >= 0)
);

alter table private.api_rate_limits enable row level security;
revoke all on table private.api_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on table private.api_rate_limits to service_role;

create or replace function public.consume_api_rate_limit(
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer
)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_count integer;
  v_started timestamptz;
begin
  if p_key_hash is null or p_key_hash !~ '^[a-f0-9]{64}$'
     or p_limit is null or p_limit < 1 or p_limit > 10000
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate limit parameters';
  end if;

  insert into private.api_rate_limits as existing (key_hash, window_started_at, request_count)
  values (p_key_hash, v_now, 1)
  on conflict (key_hash) do update
    set window_started_at = case
          when existing.window_started_at <= v_now - make_interval(secs => p_window_seconds)
          then v_now else existing.window_started_at end,
        request_count = case
          when existing.window_started_at <= v_now - make_interval(secs => p_window_seconds)
          then 1 else existing.request_count + 1 end
  returning request_count, window_started_at into v_count, v_started;

  if mod(v_count, 500) = 0 then
    delete from private.api_rate_limits
    where window_started_at < v_now - interval '1 day';
  end if;

  return query
  select
    v_count <= p_limit,
    greatest(1, ceil(extract(epoch from (
      v_started + make_interval(secs => p_window_seconds) - v_now
    )))::integer);
end;
$$;

revoke all on function public.consume_api_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limit(text, integer, integer) to service_role;
