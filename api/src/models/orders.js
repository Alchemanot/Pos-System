// Orders and their lines: table map, open, add, send to kitchen/bar, status, remove, void.
import { httpError } from '../errors.js'; // HTTP errors
import { current } from './days.js'; // open business day
import { approve } from './staff.js'; // manager approval

// SQL pieces for an order aliased `o`: what it costs (voided lines are free) and what is paid.
export const TOTAL = `coalesce((select sum(l.unit_price_minor * l.quantity) from order_line l where l.order_id = o.id and l.status <> 'voided'), 0)`; // bill total
export const PAID = `coalesce((select sum(p.amount_minor) from payment p where p.order_id = o.id and p.status = 'approved'), 0)`; // approved tenders
export const HELD = `coalesce((select sum(p.amount_minor) from payment p where p.order_id = o.id and p.status in ('approved', 'pending', 'unknown')), 0)`; // approved plus card payments still in flight: money that may be taken

// Lock an order of this venue for a change, or throw 404.
export async function lock(db, venueId, orderId) { // serialises changes to one order
  const { rows: [order] } = await db.query('select * from orders where id = $1 and venue_id = $2 for update', [orderId, venueId]); // row lock
  if (!order) throw httpError(404, 'order not found'); // unknown id or another venue's order
  return order; // the locked order
}

// Lock the order a line belongs to, so a void or delete cannot race a payment. An unknown line falls through to the caller's 409.
async function lockLineOrder(db, venueId, lineId) { // lineId from the URL
  const { rows: [l] } = await db.query('select order_id from order_line where id = $1', [lineId]); // its order
  if (l) await lock(db, venueId, l.order_id); // 404 for another venue's line
}

// When the order is fully paid and nothing is in flight: mark it paid and queue its one fiscal receipt.
export async function settle(db, orderId) { // returns the new receipt or null
  const { rows: [state] } = await db.query( // money and unfinished card payments
    `select ${TOTAL} as total, ${PAID} as paid, -- bill and paid
            (select count(*) from payment p where p.order_id = o.id and p.status in ('pending', 'unknown')) as in_flight -- terminal still working
       from orders o where o.id = $1`, // this order
    [orderId], // parameter
  ); // end of query
  if (state.in_flight > 0 || state.paid === 0 || state.paid < state.total) return null; // not finished yet; no money taken = cancel it instead
  await db.query("update orders set status = 'paid', closed_at = now() where id = $1", [orderId]); // order done, table free
  const { rows: [receipt] } = await db.query( // the unique order_id makes a second receipt impossible
    'insert into fiscal_receipt (order_id, total_minor) values ($1, $2) returning *', // pending until the printer confirms
    [orderId, state.total], // parameters
  ); // end of insert
  return receipt; // for the fiscal printer driver
}

// After a void or delete: the bill may not fall below money taken or in flight (no refunds yet); if it now equals what was paid, close it.
async function rebalance(db, orderId) { // the order is locked by the caller
  const { rows: [m] } = await db.query(`select ${TOTAL} - ${HELD} as due from orders o where o.id = $1`, [orderId]); // new statement, so it sees committed payments
  if (m.due < 0) throw httpError(409, 'the bill would be less than what is already paid or being paid by card; finish or decline the card payment first', { due_minor: m.due }); // the whole change rolls back
  return settle(db, orderId); // a void can leave nothing due
}

// Table map: every table and its open order, if any.
export async function tables(db, venueId) { // venueId from the token
  const { rows } = await db.query( // tables with open orders
    `select t.id, t.label, t.area, o.id as order_id -- order_id is null when the table is free
       from dining_table t -- tables
       left join orders o on o.table_id = t.id and o.status = 'open' -- the open order, if any
      where t.venue_id = $1 -- this venue
      order by t.area, t.label`, // grouped by area
    [venueId], // parameter
  ); // end of query
  return rows; // the map
}

// Open an order on the open business day, on a table or at the counter.
export async function open(db, user, tableId = null) { // tableId: null for takeaway / counter
  const day = await current(db, user.venueId); // orders after midnight still book here
  if (!day) throw httpError(409, 'no business day is open; open the day first'); // nothing can be sold
  if (tableId) { // a table order
    const { rows: [taken] } = await db.query("select id from orders where table_id = $1 and status = 'open'", [tableId]); // already open?
    if (taken) throw httpError(409, 'table already has an open order', { order_id: taken.id }); // second waiter sees the live order
  }
  const { rows: [order] } = await db.query( // create it; the table must be in this venue
    `insert into orders (venue_id, business_day_id, table_id, staff_id) -- who and where
     select $1, $2, $3, $4 -- values
      where $3::bigint is null or exists (select 1 from dining_table where id = $3 and venue_id = $1) -- table check
     returning id`, // new id
    [user.venueId, day.id, tableId, user.staffId], // parameters
  ); // end of insert
  if (!order) throw httpError(404, 'table not found'); // table of another venue or unknown
  return get(db, user.venueId, order.id); // the full order as the answer
}

// One order with lines, payments, receipt and totals.
export async function get(db, venueId, orderId) { // ids from the token and URL
  const { rows: [order] } = await db.query( // header and totals
    `select o.*, ${TOTAL} as total_minor, ${PAID} as paid_minor -- order with money figures
       from orders o where o.id = $1 and o.venue_id = $2`, // this venue only
    [orderId, venueId], // parameters
  ); // end of query
  if (!order) throw httpError(404, 'order not found'); // unknown id
  const lines = (await db.query('select * from order_line where order_id = $1 order by id', [orderId])).rows; // items
  const payments = (await db.query('select * from payment where order_id = $1 order by id', [orderId])).rows; // tenders
  const receipt = (await db.query('select * from fiscal_receipt where order_id = $1', [orderId])).rows[0] ?? null; // fiscal receipt, once paid
  return { ...order, due_minor: order.total_minor - order.paid_minor, lines, payments, receipt }; // one payload for the order screen
}

// Add an item. Name, price (with modifiers), tax and station are copied into the line.
export async function addLine(db, user, orderId, { menu_item_id, quantity = 1, modifier_ids = [] }) { // body fields
  const order = await lock(db, user.venueId, orderId); // lock the order
  if (order.status !== 'open') throw httpError(409, 'order is not open'); // paid or cancelled
  const { rows: [item] } = await db.query( // the item, from this venue's menu
    `select i.* from menu_item i join menu_category c on c.id = i.category_id -- item and its category
      where i.id = $1 and c.venue_id = $2 and i.active`, // this venue, still on the menu
    [menu_item_id, user.venueId], // parameters
  ); // end of query
  if (!item) throw httpError(404, 'menu item not found'); // unknown or hidden
  if (item.sold_out) { // sold out: reject before sending, offer others
    const { rows: alternatives } = await db.query( // available items from the same category
      'select id, name, price_minor from menu_item where category_id = $1 and id <> $2 and active and not sold_out limit 5', // up to five
      [item.category_id, item.id], // parameters
    ); // end of query
    throw httpError(409, 'item is sold out', { alternatives }); // UI shows the alternatives
  }
  const { rows: mods } = await db.query( // chosen modifiers that belong to this item
    'select name, price_delta_minor from menu_modifier where menu_item_id = $1 and id = any($2::bigint[])', // only this item's
    [item.id, modifier_ids], // parameters
  ); // end of query
  if (mods.length !== new Set(modifier_ids).size) throw httpError(422, 'a modifier does not belong to this item'); // foreign id
  const price = item.price_minor + mods.reduce((sum, m) => sum + m.price_delta_minor, 0); // unit price with extras
  const { rows: [line] } = await db.query( // the line with its copies
    `insert into order_line (order_id, menu_item_id, name, unit_price_minor, tax_rate_bp, quantity, modifiers, station) -- snapshot
     values ($1, $2, $3, $4, $5, $6, $7, $8) -- placeholders
     returning *`, // the stored line
    [orderId, item.id, item.name, price, item.tax_rate_bp, quantity, mods.map((m) => m.name).join(', ') || null, item.station], // parameters
  ); // end of insert
  return line; // the new line
}

// Send new lines to the kitchen and bar screens. Sending twice is harmless: only 'new' lines move.
export async function send(db, user, orderId) { // orderId from the URL
  await lock(db, user.venueId, orderId); // order exists and belongs to this venue
  const { rows } = await db.query("update order_line set status = 'sent' where order_id = $1 and status = 'new' returning id, station", [orderId]); // new -> sent
  return { sent: rows }; // what went where
}

// Kitchen or bar screen: lines waiting, cooking or ready.
export async function kitchen(db, venueId, station) { // station: kitchen or bar
  const { rows } = await db.query( // the station's queue
    `select l.id, l.name, l.quantity, l.modifiers, l.status, l.created_at, -- what to make
            o.id as order_id, t.label as table_label, s.name as waiter -- for whom
       from order_line l -- lines
       join orders o on o.id = l.order_id -- their order
       left join dining_table t on t.id = o.table_id -- its table, if any
       join staff s on s.id = o.staff_id -- its waiter
      where o.venue_id = $1 and l.station = $2 and l.status in ('sent', 'preparing', 'ready') -- open work here
      order by l.created_at`, // oldest first
    [venueId, station], // parameters
  ); // end of query
  return rows; // the queue
}

// Allowed earlier states for each move. Ready -> preparing undoes a mistaken "ready".
const FROM = { preparing: ['sent', 'ready'], ready: ['preparing'], served: ['ready'] }; // target -> allowed current states

// Move a line forward on the kitchen/bar screen or mark it served.
export async function setStatus(db, user, lineId, status) { // status: preparing, ready, served
  const { rows: [line] } = await db.query( // only an allowed move in this venue
    `update order_line l set status = $2 -- the new state
       from orders o -- its order
      where l.id = $1 and o.id = l.order_id and o.venue_id = $3 and l.status = any($4) -- this venue, allowed from-state
      returning l.*`, // the updated line
    [lineId, status, user.venueId, FROM[status]], // parameters
  ); // end of update
  if (!line) throw httpError(409, `line cannot move to ${status}`); // unknown line or wrong state
  return line; // the updated line
}

// Delete a line that was never sent. Anything sent must be voided instead.
export async function remove(db, user, lineId) { // lineId from the URL
  await lockLineOrder(db, user.venueId, lineId); // serialise with payments
  const { rows: [line] } = await db.query( // delete only unsent lines of open orders here
    `delete from order_line l using orders o -- join to the order
      where l.id = $1 and o.id = l.order_id and o.venue_id = $2 and o.status = 'open' and l.status = 'new' -- unsent only
      returning l.*`, // the deleted line
    [lineId, user.venueId], // parameters
  ); // end of delete
  if (!line) throw httpError(409, 'only unsent lines can be deleted; void it instead'); // sent or unknown
  await rebalance(db, line.order_id); // not below what was paid; may close the bill
  return line; // what was removed
}

// Cancel an order that bills nothing, so its table is free again. Each void already had its manager approval.
export async function cancel(db, user, orderId) { // orderId from the URL
  const order = await lock(db, user.venueId, orderId); // lock the order
  if (order.status !== 'open') throw httpError(409, 'order is not open'); // paid or already cancelled
  const { rows: [left] } = await db.query( // what still stands in the way
    `select (select count(*) from order_line where order_id = $1 and status not in ('new', 'voided')) as live_lines, -- sent and not voided
            (select count(*) from payment where order_id = $1 and status <> 'declined') as payments -- money taken or in flight`,
    [orderId], // parameter
  ); // end of query
  if (left.live_lines || left.payments) throw httpError(409, 'only an order with nothing sent and no payments can be cancelled; void its items first', left); // say what is left
  await db.query("delete from order_line where order_id = $1 and status = 'new'", [orderId]); // unsent lines go, as with Remove
  await db.query("update orders set status = 'cancelled', closed_at = now() where id = $1", [orderId]); // closed, table free
  await db.query( // audit record
    "insert into audit_log (staff_id, action, order_id, reason) values ($1, 'cancel', $2, 'nothing left to bill')", // who, what, why
    [user.staffId, orderId], // parameters
  ); // end of insert
  return get(db, user.venueId, orderId); // the cancelled order
}

// Void a sent line: manager approval, a reason, and an audit record. Not after payment.
export async function voidLine(db, user, lineId, { reason, approver }) { // body fields
  const approverId = await approve(db, user, approver); // who approved
  await lockLineOrder(db, user.venueId, lineId); // serialise with payments
  const { rows: [line] } = await db.query( // void it while the order is still open
    `update order_line l set status = 'voided', void_reason = $3, voided_by = $4, void_approved_by = $5 -- who, why, approver
       from orders o -- its order
      where l.id = $1 and o.id = l.order_id and o.venue_id = $2 and o.status = 'open' and l.status <> 'voided' -- not paid, not twice
      returning l.*`, // the voided line
    [lineId, user.venueId, reason, user.staffId, approverId], // parameters
  ); // end of update
  if (!line) throw httpError(409, 'line cannot be voided (unknown, already voided, or the order is paid)'); // after payment: refund only
  await db.query( // audit record
    "insert into audit_log (staff_id, approver_id, action, order_id, reason) values ($1, $2, 'void', $3, $4)", // who, approver, what, why
    [user.staffId, approverId, line.order_id, reason], // parameters
  ); // end of insert
  await rebalance(db, line.order_id); // not below what was paid; may close the bill
  return line; // the voided line
}
