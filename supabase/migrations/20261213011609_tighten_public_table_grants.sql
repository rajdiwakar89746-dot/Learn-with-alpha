-- Reduce Data API privileges to the minimum required by existing RLS policies.
-- RLS policies remain unchanged; this migration does not alter trading or strategy logic.
revoke all privileges on table
  public.bookings,
  public.chart_workspace_layouts,
  public.course_enquiries,
  public.course_entitlements,
  public.course_payments,
  public.course_videos,
  public.courses,
  public.lesson_progress,
  public.site_settings
from anon, authenticated;

grant insert on table public.bookings to anon;
grant select, insert, update, delete on table public.bookings to authenticated;

grant select, insert, update, delete on table public.chart_workspace_layouts to authenticated;

grant insert on table public.course_enquiries to anon;
grant select, insert on table public.course_enquiries to authenticated;

grant select on table public.course_entitlements to authenticated;
grant select on table public.course_payments to authenticated;

grant select, insert, update, delete on table public.course_videos to authenticated;

grant select on table public.courses to anon, authenticated;
grant insert, update, delete on table public.courses to authenticated;

grant select, insert, update, delete on table public.lesson_progress to authenticated;

grant select on table public.site_settings to anon, authenticated;
grant insert, update, delete on table public.site_settings to authenticated;
