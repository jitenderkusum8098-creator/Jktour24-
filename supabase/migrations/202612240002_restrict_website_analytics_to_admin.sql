-- Restrict website lead and analytics reads to users explicitly authorized as JKTour24 admins.
drop policy if exists "Authenticated admins can view JKTour24 website leads" on public.jktour24_website_leads;
create policy "Authenticated admins can view JKTour24 website leads"
  on public.jktour24_website_leads for select to authenticated
  using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Authenticated admins can update JKTour24 website leads" on public.jktour24_website_leads;
create policy "Authenticated admins can update JKTour24 website leads"
  on public.jktour24_website_leads for update to authenticated
  using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  with check (
    (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    and lead_status in ('New Lead','Interested','Called','Booking Done','Not Interested')
  );

drop policy if exists "Authenticated admins can view JKTour24 website events" on public.jktour24_website_events;
create policy "Authenticated admins can view JKTour24 website events"
  on public.jktour24_website_events for select to authenticated
  using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
