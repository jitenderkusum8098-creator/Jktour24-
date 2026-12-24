-- JKTour24 website visitor analytics and welcome-popup leads
-- Public visitors can submit events/leads only. Only authenticated admin sessions can read them.

create table if not exists public.jktour24_website_leads (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (char_length(btrim(full_name)) between 2 and 100),
  mobile text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  visitor_id text not null check (char_length(visitor_id) between 8 and 100),
  source_page text check (source_page is null or char_length(source_page) <= 500),
  consent_contact boolean not null default false check (consent_contact = true),
  lead_status text not null default 'New Lead'
    check (lead_status in ('New Lead','Interested','Called','Booking Done','Not Interested')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists jktour24_website_leads_created_idx
  on public.jktour24_website_leads (created_at desc);
create index if not exists jktour24_website_leads_status_idx
  on public.jktour24_website_leads (lead_status, created_at desc);

alter table public.jktour24_website_leads enable row level security;
grant insert on public.jktour24_website_leads to anon;
grant select, update on public.jktour24_website_leads to authenticated;

drop policy if exists "Public can submit JKTour24 website leads" on public.jktour24_website_leads;
create policy "Public can submit JKTour24 website leads"
  on public.jktour24_website_leads for insert to anon
  with check (consent_contact = true);

drop policy if exists "Authenticated admins can view JKTour24 website leads" on public.jktour24_website_leads;
create policy "Authenticated admins can view JKTour24 website leads"
  on public.jktour24_website_leads for select to authenticated
  using (true);

drop policy if exists "Authenticated admins can update JKTour24 website leads" on public.jktour24_website_leads;
create policy "Authenticated admins can update JKTour24 website leads"
  on public.jktour24_website_leads for update to authenticated
  using (true)
  with check (lead_status in ('New Lead','Interested','Called','Booking Done','Not Interested'));

create table if not exists public.jktour24_website_events (
  id uuid primary key default gen_random_uuid(),
  visitor_id text not null check (char_length(visitor_id) between 8 and 100),
  session_id text not null check (char_length(session_id) between 8 and 100),
  event_type text not null check (event_type in (
    'page_view','click','scroll','popup_skipped','popup_submitted',
    'booking_attempt','booking_submitted'
  )),
  page_path text not null check (char_length(page_path) between 1 and 500),
  page_title text check (page_title is null or char_length(page_title) <= 200),
  package_slug text check (package_slug is null or char_length(package_slug) <= 100),
  element_label text check (element_label is null or char_length(element_label) <= 100),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists jktour24_website_events_created_idx
  on public.jktour24_website_events (created_at desc);
create index if not exists jktour24_website_events_type_idx
  on public.jktour24_website_events (event_type, created_at desc);
create index if not exists jktour24_website_events_visitor_idx
  on public.jktour24_website_events (visitor_id, created_at desc);

alter table public.jktour24_website_events enable row level security;
grant insert on public.jktour24_website_events to anon;
grant select on public.jktour24_website_events to authenticated;

drop policy if exists "Public can record JKTour24 website events" on public.jktour24_website_events;
create policy "Public can record JKTour24 website events"
  on public.jktour24_website_events for insert to anon
  with check (
    event_type in ('page_view','click','scroll','popup_skipped','popup_submitted','booking_attempt','booking_submitted')
    and jsonb_typeof(metadata) = 'object'
  );

drop policy if exists "Authenticated admins can view JKTour24 website events" on public.jktour24_website_events;
create policy "Authenticated admins can view JKTour24 website events"
  on public.jktour24_website_events for select to authenticated
  using (true);
