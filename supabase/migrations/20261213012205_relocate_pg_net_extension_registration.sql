-- Move pg_net's extension registration out of public.
-- pg_net is non-relocatable; Supabase documents drop/recreate as the supported path.
-- Preserve its short-lived response cache while recreating it. The request queue was
-- verified empty before applying this migration. Cron jobs continue to use net.http_post.
DO $migration$
DECLARE
  current_schema text;
BEGIN
  SELECT n.nspname
    INTO current_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_net';

  IF current_schema = 'public' THEN
    CREATE TEMP TABLE pg_net_response_backup ON COMMIT DROP AS
    SELECT id, status_code, content_type, headers, content, timed_out, error_msg, created
    FROM net._http_response;

    DROP EXTENSION pg_net;
    CREATE EXTENSION pg_net WITH SCHEMA extensions;

    INSERT INTO net._http_response
      (id, status_code, content_type, headers, content, timed_out, error_msg, created)
    SELECT id, status_code, content_type, headers, content, timed_out, error_msg, created
    FROM pg_temp.pg_net_response_backup;
  END IF;
END
$migration$;
