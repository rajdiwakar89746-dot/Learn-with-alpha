-- Expired course access must stop at the database policy layer,
-- even if a scheduled expiry job is delayed.
drop policy if exists "Enrolled students can read their purchased course videos" on public.course_videos;
create policy "Enrolled students can read their purchased course videos"
on public.course_videos
for select
to authenticated
using (
  is_published = true
  and exists (
    select 1
    from public.courses c
    join public.course_entitlements e on e.course_id = c.id
    where c.id = course_videos.course_id
      and c.is_published = true
      and e.user_id = (select auth.uid())
      and e.status = 'active'
      and (e.expires_at is null or e.expires_at > now())
  )
);

drop policy if exists "Students manage their own lesson progress" on public.lesson_progress;
create policy "Students manage their own lesson progress"
on public.lesson_progress
for all
to authenticated
using (
  auth.uid() = user_id
  and exists (
    select 1 from public.course_entitlements e
    where e.user_id = auth.uid()
      and e.course_id = lesson_progress.course_id
      and e.status = 'active'
      and (e.expires_at is null or e.expires_at > now())
  )
  and exists (
    select 1 from public.course_videos v
    where v.id = lesson_progress.lesson_id
      and v.course_id = lesson_progress.course_id
      and v.is_published = true
  )
)
with check (
  auth.uid() = user_id
  and exists (
    select 1 from public.course_entitlements e
    where e.user_id = auth.uid()
      and e.course_id = lesson_progress.course_id
      and e.status = 'active'
      and (e.expires_at is null or e.expires_at > now())
  )
  and exists (
    select 1 from public.course_videos v
    where v.id = lesson_progress.lesson_id
      and v.course_id = lesson_progress.course_id
      and v.is_published = true
  )
);
