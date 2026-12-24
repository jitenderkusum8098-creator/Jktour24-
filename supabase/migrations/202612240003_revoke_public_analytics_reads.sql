-- Remove inherited/public read privileges from private visitor and lead data.
revoke all on table public.jktour24_website_leads from public, anon;
grant insert on table public.jktour24_website_leads to anon;
grant select, update on table public.jktour24_website_leads to authenticated;

revoke all on table public.jktour24_website_events from public, anon;
grant insert on table public.jktour24_website_events to anon;
grant select on table public.jktour24_website_events to authenticated;
