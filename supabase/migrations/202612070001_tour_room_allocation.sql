-- JKTour24 Multi-Hotel Room Allocation
-- Run this once in Supabase SQL Editor before deploying the updated Edge Function.
create table if not exists public.tour_room_hotels (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.tour_journeys(id) on delete cascade,
  hotel_name text not null check (char_length(hotel_name) between 1 and 180),
  address text,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists tour_room_hotels_journey_idx on public.tour_room_hotels(journey_id);

create table if not exists public.tour_room_rooms (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.tour_journeys(id) on delete cascade,
  hotel_id uuid not null references public.tour_room_hotels(id) on delete cascade,
  room_number text not null check (char_length(room_number) between 1 and 40),
  capacity integer not null check (capacity between 1 and 20),
  created_at timestamptz not null default now(),
  unique (hotel_id, room_number)
);
create index if not exists tour_room_rooms_journey_idx on public.tour_room_rooms(journey_id);

create table if not exists public.tour_room_assignments (
  id uuid primary key default gen_random_uuid(),
  journey_id uuid not null references public.tour_journeys(id) on delete cascade,
  hotel_id uuid not null references public.tour_room_hotels(id) on delete cascade,
  room_id uuid not null references public.tour_room_rooms(id) on delete cascade,
  booking_id uuid not null references public.bookings(id) on delete cascade,
  ticket_number text not null,
  passenger_index integer not null default 0 check (passenger_index >= 0),
  passenger_name text not null,
  assigned_by uuid,
  updated_at timestamptz not null default now(),
  unique (journey_id, booking_id, passenger_index)
);
create index if not exists tour_room_assignments_room_idx on public.tour_room_assignments(room_id);
create index if not exists tour_room_assignments_booking_idx on public.tour_room_assignments(booking_id);

alter table public.tour_room_hotels enable row level security;
alter table public.tour_room_rooms enable row level security;
alter table public.tour_room_assignments enable row level security;
grant select, insert, update, delete on public.tour_room_hotels, public.tour_room_rooms, public.tour_room_assignments to service_role;
-- Access is intentionally through the service-role Edge Function after role checks.


-- Store verified passenger ages and Adult/Child classification in room allocations.
alter table public.tour_room_assignments add column if not exists passenger_age integer check (passenger_age is null or passenger_age between 0 and 120);
alter table public.tour_room_assignments add column if not exists passenger_type text not null default 'Unknown' check (passenger_type in ('Adult','Child','Unknown'));

alter table public.tour_room_assignments add column if not exists ticketed boolean not null default true;
update public.tour_room_assignments set ticketed=case when passenger_type='Child' and passenger_age is not null and passenger_age<6 then false else true end;
