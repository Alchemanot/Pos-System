-- Guest ordering from the table QR menu, for a database created before it existed. Safe to run twice.
-- Run: psql -h localhost -p 5433 -U postgres -d pos_test -v ON_ERROR_STOP=1 -f db/migrations/001-guest-ordering.sql
begin; -- all or nothing
alter table dining_table add column if not exists guest_token text not null unique default replace(gen_random_uuid()::text, '-', ''); -- each existing table gets its own secret
create table if not exists guest_request ( -- same as in schema.sql
  id         bigint generated always as identity primary key, -- sequential id, for staff
  key        uuid not null unique default gen_random_uuid(), -- the guest's handle for checking the status
  venue_id   bigint not null references venue (id), -- which venue
  table_id   bigint not null references dining_table (id), -- the table whose QR code was used
  items      jsonb not null, -- what the guest chose
  status     text not null default 'pending' check (status in ('pending', 'accepted', 'declined')), -- waiting or decided
  created_at timestamptz not null default now(), -- when the guest sent it
  decided_at timestamptz, -- when a waiter decided
  decided_by bigint references staff (id), -- which waiter
  order_id   bigint references orders (id), -- the bill it was added to
  check (status = 'pending' or (decided_at is not null and decided_by is not null)), -- a decision has who and when
  check (status <> 'accepted' or order_id is not null) -- an accepted request is on a bill
); -- end guest_request
create index if not exists guest_request_pending_idx on guest_request (venue_id) where status = 'pending'; -- the waiters' queue
create index if not exists guest_request_table_id_idx on guest_request (table_id); -- foreign key
create index if not exists guest_request_order_id_idx on guest_request (order_id); -- foreign key
create index if not exists guest_request_decided_by_idx on guest_request (decided_by); -- foreign key
commit; -- done
