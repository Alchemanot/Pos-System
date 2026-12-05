-- Prototype POS database: one schema (public), one file, 13 tables.
-- Kept from CLAUDE.md because they cost one column or constraint each:
--   money in integer minor units (1 MKD = 100), name/price/tax copied into each order line,
--   tax rate per item, business day separate from calendar day, who/why/approver on voids.
-- Left out until needed: multi-tenancy/RLS, event sourcing, cloud outbox, print/fiscal queues, split checks.

create table venue ( -- one restaurant, café or bar
  id         bigint generated always as identity primary key, -- sequential id
  name       text not null, -- shown on screens and receipts
  timezone   text not null default 'Europe/Skopje' -- for business-day cut-off
); -- end venue

create table dining_table ( -- a table guests sit at
  id       bigint generated always as identity primary key, -- sequential id
  venue_id bigint not null references venue (id), -- which venue
  label    text not null, -- e.g. "12"
  area     text not null default 'Main room', -- e.g. "Winter garden"
  guest_token text not null unique default replace(gen_random_uuid()::text, '-', ''), -- secret in the table's QR code: guests order only for the table they sit at
  unique (venue_id, label) -- no duplicate table numbers
); -- end dining_table

create table staff ( -- every employee has their own login (no shared accounts)
  id       bigint generated always as identity primary key, -- sequential id
  venue_id bigint not null references venue (id), -- where they work
  name     text not null, -- shown on the PIN screen
  role     text not null check (role in ('cashier', 'waiter', 'kitchen', 'bar', 'supervisor', 'manager', 'owner')), -- roles from the screens
  pin_hash text not null, -- hashed 4-digit PIN, never the PIN itself
  active   boolean not null default true -- leavers are deactivated, not deleted
); -- end staff
create index on staff (venue_id); -- PIN screen lists staff by venue

create table menu_category ( -- category tab on the ordering screen
  id         bigint generated always as identity primary key, -- sequential id
  venue_id   bigint not null references venue (id), -- whose menu
  name       text not null, -- e.g. "Скара"
  sort_order integer not null default 0 -- tab order
); -- end menu_category
create index on menu_category (venue_id); -- categories of a venue

create table menu_item ( -- something that can be ordered; each portion size is its own item
  id            bigint generated always as identity primary key, -- sequential id
  category_id   bigint not null references menu_category (id), -- its tab
  name          text not null, -- e.g. "Ќебапи 10 парчиња"
  price_minor   bigint not null check (price_minor >= 0), -- tax-inclusive price in minor units
  tax_rate_bp   integer not null check (tax_rate_bp between 0 and 10000), -- VAT in basis points: 1000 = 10%
  station       text not null default 'kitchen' check (station in ('kitchen', 'bar')), -- where it is prepared
  allergens     text, -- null = unknown: guest menu shows "ask staff"
  sold_out      boolean not null default false, -- "86" flag
  active        boolean not null default true -- hidden instead of deleted, so old orders keep their link
); -- end menu_item
create index on menu_item (category_id); -- items of a category

create table menu_modifier ( -- optional extra on an item, e.g. "Кајмак +50"
  id                bigint generated always as identity primary key, -- sequential id
  menu_item_id      bigint not null references menu_item (id), -- which item it belongs to
  name              text not null, -- e.g. "Кајмак"
  price_delta_minor bigint not null default 0 -- added to the item price
); -- end menu_modifier
create index on menu_modifier (menu_item_id); -- modifiers of an item

create table business_day ( -- trading day; orders after midnight still book to it
  id            bigint generated always as identity primary key, -- sequential id
  venue_id      bigint not null references venue (id), -- which venue
  business_date date not null, -- the day it counts as
  opened_at     timestamptz not null default now(), -- when it was opened
  closed_at     timestamptz, -- null while open
  unique (venue_id, business_date) -- one row per date
); -- end business_day
create unique index business_day_one_open on business_day (venue_id) where closed_at is null; -- only one open day per venue

create table orders ( -- one table's or one counter guest's order
  id              bigint generated always as identity primary key, -- sequential id
  venue_id        bigint not null references venue (id), -- which venue
  business_day_id bigint not null references business_day (id), -- the trading day it belongs to
  table_id        bigint references dining_table (id), -- null for takeaway / counter
  staff_id        bigint not null references staff (id), -- who opened it
  status          text not null default 'open' check (status in ('open', 'paid', 'cancelled')), -- lifecycle
  opened_at       timestamptz not null default now(), -- server time, not device time
  closed_at       timestamptz -- set when paid or cancelled
); -- end orders
create unique index orders_one_open_per_table on orders (table_id) where status = 'open'; -- two waiters cannot open the same table
create index on orders (venue_id, status); -- open bills screen
create index on orders (business_day_id); -- day reports
create index on orders (staff_id); -- per-waiter reports

create table order_line ( -- one item on an order
  id               bigint generated always as identity primary key, -- sequential id
  order_id         bigint not null references orders (id), -- which order
  menu_item_id     bigint references menu_item (id), -- link only; the copies below are what is billed
  name             text not null, -- copied at order time, so menu edits never change a bill
  unit_price_minor bigint not null check (unit_price_minor >= 0), -- copied price incl. modifiers
  tax_rate_bp      integer not null, -- copied tax rate
  quantity         integer not null default 1 check (quantity > 0), -- how many
  modifiers        text, -- copied modifier names, e.g. "Кајмак"
  station          text not null, -- copied routing: kitchen or bar
  status           text not null default 'new' check (status in ('new', 'sent', 'preparing', 'ready', 'served', 'voided')), -- kitchen progress
  void_reason      text, -- why it was voided
  voided_by        bigint references staff (id), -- who voided it
  void_approved_by bigint references staff (id), -- manager who approved
  created_at       timestamptz not null default now(), -- when it was added
  check (status <> 'voided' or (void_reason is not null and voided_by is not null and void_approved_by is not null)) -- a void needs who, why and approver
); -- end order_line
create index on order_line (order_id); -- lines of an order
create index on order_line (menu_item_id); -- sales per item
create index on order_line (station, status) where status in ('sent', 'preparing', 'ready'); -- kitchen and bar screens
create index on order_line (voided_by); -- void report
create index on order_line (void_approved_by); -- approvals report

create table payment ( -- one tender; an order can have several (cash + card, split between guests)
  id              bigint generated always as identity primary key, -- sequential id, also the card terminal reference
  order_id        bigint not null references orders (id), -- which order
  method          text not null check (method in ('cash', 'card')), -- how
  amount_minor    bigint not null check (amount_minor > 0), -- part of the bill this tender covers
  tip_minor       bigint not null default 0 check (tip_minor >= 0), -- tip, kept apart from the bill
  change_minor    bigint not null default 0 check (change_minor >= 0), -- change returned
  status          text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'unknown')), -- card outcome; cash is approved at once
  idempotency_key uuid not null unique, -- the client's retry key: a double tap never charges twice
  created_at      timestamptz not null default now(), -- when it was taken
  check (method = 'cash' or change_minor = 0) -- change only on the cash part
); -- end payment
create index on payment (order_id); -- tenders of an order

create table fiscal_receipt ( -- the legal receipt printed by the certified fiscal printer
  id            bigint generated always as identity primary key, -- sequential id
  order_id      bigint not null unique references orders (id), -- never two fiscal receipts for one sale
  total_minor   bigint not null check (total_minor >= 0), -- amount sent to the printer
  status        text not null default 'pending' check (status in ('pending', 'printed', 'unknown')), -- unknown: ask the printer before reprinting
  fiscal_number text, -- number the printer returned
  printed_at    timestamptz, -- when it printed
  check (status <> 'printed' or fiscal_number is not null) -- printed receipts carry their number
); -- end fiscal_receipt

create table audit_log ( -- voids, discounts, refunds, no-sales: who, what, when, why, approver
  id          bigint generated always as identity primary key, -- sequential id
  staff_id    bigint not null references staff (id), -- who did it
  approver_id bigint references staff (id), -- manager who approved, if needed
  action      text not null, -- e.g. 'void', 'no_sale'
  order_id    bigint references orders (id), -- the order involved, if any
  reason      text, -- why
  at          timestamptz not null default now() -- when (server time)
); -- end audit_log
create index on audit_log (staff_id, at); -- exception report per employee
create index on audit_log (approver_id); -- approvals per manager
create index on audit_log (order_id); -- history of an order

create table guest_request ( -- an order a guest sent from the table QR menu; nothing is billed until a waiter accepts it
  id         bigint generated always as identity primary key, -- sequential id, for staff
  key        uuid not null unique default gen_random_uuid(), -- the guest's handle for checking the status; ids would be guessable
  venue_id   bigint not null references venue (id), -- which venue
  table_id   bigint not null references dining_table (id), -- the table whose QR code was used
  items      jsonb not null, -- [{"menu_item_id": 7, "quantity": 2}] as the guest chose them; prices are copied only on accept
  status     text not null default 'pending' check (status in ('pending', 'accepted', 'declined')), -- waiting for a waiter, or decided
  created_at timestamptz not null default now(), -- when the guest sent it
  decided_at timestamptz, -- when a waiter accepted or declined it
  decided_by bigint references staff (id), -- which waiter
  order_id   bigint references orders (id), -- the bill it was added to
  check (status = 'pending' or (decided_at is not null and decided_by is not null)), -- a decision has who and when
  check (status <> 'accepted' or order_id is not null) -- an accepted request is on a bill
); -- end guest_request
create index on guest_request (venue_id) where status = 'pending'; -- the waiters' queue
create index on guest_request (table_id); -- foreign key; requests per table
create index on guest_request (order_id); -- foreign key
create index on guest_request (decided_by); -- foreign key; decisions per waiter
