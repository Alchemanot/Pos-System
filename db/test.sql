-- Self-check for schema.sql: each rule the schema promises is tried once. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin; -- nothing below is kept

create function pg_temp.expect_error(stmt text, pattern text) returns void language plpgsql as $$ -- statement must fail with a matching message
declare failed boolean := false; -- did it fail as expected?
begin -- function body
  begin execute stmt; -- try the statement
  exception when others then -- it failed
    if sqlerrm not ilike pattern then raise exception 'wrong error for %: %', stmt, sqlerrm; end if; -- failed for another reason
    failed := true; -- failed for the expected reason
  end; -- end of try
  if not failed then raise exception 'should have failed (%): %', pattern, stmt; end if; -- it succeeded: the rule is missing
end $$; -- end expect_error

insert into venue (name) values ('Бистро Демо'); -- venue 1
insert into dining_table (venue_id, label) values (1, '12'); -- table 1
insert into staff (venue_id, name, role, pin_hash) values (1, 'Waiter', 'waiter', 'x'), (1, 'Manager', 'manager', 'x'); -- staff 1 and 2
insert into menu_category (venue_id, name) values (1, 'Скара'); -- category 1
insert into menu_item (category_id, name, price_minor, tax_rate_bp) values (1, 'Ќебапи 10', 25000, 1000); -- item 1, 250 MKD
insert into business_day (venue_id, business_date) values (1, '2026-12-03'); -- day 1, open
insert into orders (venue_id, business_day_id, table_id, staff_id) values (1, 1, 1, 1); -- order 1 on table 12
insert into order_line (order_id, menu_item_id, name, unit_price_minor, tax_rate_bp, station) -- line 1, copied from the menu
  select 1, id, name, price_minor, tax_rate_bp, station from menu_item where id = 1; -- snapshot

do $$ -- the checks
begin -- block body
  perform pg_temp.expect_error($s$ insert into orders (venue_id, business_day_id, table_id, staff_id) values (1, 1, 1, 1) $s$, '%orders_one_open_per_table%'); -- one open order per table
  perform pg_temp.expect_error($s$ insert into business_day (venue_id, business_date) values (1, '2026-12-04') $s$, '%business_day_one_open%'); -- one open day per venue
  update menu_item set price_minor = 30000 where id = 1; -- owner changes the price
  assert (select unit_price_minor from order_line where id = 1) = 25000, 'menu edit changed an existing line'; -- the bill keeps the old price
  perform pg_temp.expect_error($s$ update order_line set status = 'voided' where id = 1 $s$, '%violates check constraint%'); -- void needs who, why, approver
  update order_line set status = 'voided', void_reason = 'complaint', voided_by = 1, void_approved_by = 2 where id = 1; -- complete void works
  perform pg_temp.expect_error($s$ insert into payment (order_id, method, amount_minor, change_minor, idempotency_key)
    values (1, 'card', 1000, 100, gen_random_uuid()) $s$, '%violates check constraint%'); -- no change on card
  insert into payment (order_id, method, amount_minor, change_minor, status, idempotency_key)
    values (1, 'cash', 1000, 100, 'approved', '00000000-0000-0000-0000-000000000001'); -- cash with change works
  perform pg_temp.expect_error($s$ insert into payment (order_id, method, amount_minor, idempotency_key)
    values (1, 'cash', 1000, '00000000-0000-0000-0000-000000000001') $s$, '%payment_idempotency_key_key%'); -- retry cannot charge twice
  insert into fiscal_receipt (order_id, total_minor) values (1, 1000); -- receipt queued
  perform pg_temp.expect_error($s$ insert into fiscal_receipt (order_id, total_minor) values (1, 1000) $s$, '%fiscal_receipt_order_id_key%'); -- never two receipts per sale
  perform pg_temp.expect_error($s$ update fiscal_receipt set status = 'printed' where order_id = 1 $s$, '%violates check constraint%'); -- printed needs its number
  assert not exists ( -- every foreign key has an index starting with its column
    select 1 from pg_constraint c -- foreign keys
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace -- in this schema
       and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and (i.indkey::int2[])[0] = c.conkey[1])), -- no leading index
    'a foreign key has no index'; -- message on failure
  raise notice 'All schema checks passed.'; -- success line
end $$; -- end of checks

rollback; -- leave the database empty
