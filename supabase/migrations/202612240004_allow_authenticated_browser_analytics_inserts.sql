-- Allow the browser to submit constrained analytics events and consented leads
-- whether it has an anonymous or authenticated Supabase session.
drop policy if exists "Public can record JKTour24 website events" on public.jktour24_website_events;
create policy "Public can record JKTour24 website events"
  on public.jktour24_website_events
  for insert to anon, authenticated
  with check (
    event_type in ('page_view','click','scroll','popup_skipped','popup_submitted','booking_attempt','booking_submitted')
    and jsonb_typeof(metadata) = 'object'
  );

drop policy if exists "Public can submit JKTour24 website leads" on public.jktour24_website_leads;
create policy "Public can submit JKTour24 website leads"
  on public.jktour24_website_leads
  for insert to anon, authenticated
  with check (consent_contact = true);
