// Guest ordering from the table QR menu: guests send requests, a waiter accepts (to the kitchen and bar) or declines.
import { httpError } from '../errors.js'; // HTTP errors
import { current } from './days.js'; // open business day
import * as orders from './orders.js'; // open, add lines
import * as menu from './menu.js'; // the menu guests see

const MAX_PENDING = 3; // waiting requests per table; stops a link left open from flooding the waiters

// The table a QR code belongs to, in this venue; null for an unknown or old code.
async function tableOf(db, venueId, token) { // token from the QR code
  if (!token) return null; // browsing without a table
  const { rows: [table] } = await db.query('select id, label from dining_table where guest_token = $1 and venue_id = $2', [token, venueId]); // secret lookup
  return table ?? null; // the table or nothing
}

// The guest menu: the venue's name, its menu, and the table when the QR code is valid. Null when the venue does not exist.
export async function guestMenu(db, venueId, token) { // venueId from the hub's VENUE_ID
  const { rows: [venue] } = await db.query('select name from venue where id = $1', [venueId]); // the venue's name for the page title
  if (!venue) return null; // hub pinned to a venue that is not there
  const table = await tableOf(db, venueId, token); // ordering needs a table
  return { venue: venue.name, table: table && { label: table.label }, ordering: Boolean(table && await current(db, venueId)), menu: await menu.get(db, venueId) }; // ordering only while a day is open
}

// A guest sends an order. Checked now so the guest hears at once; checked again when a waiter accepts.
export async function request(db, venueId, token, items) { // items: [{ menu_item_id, quantity }]
  const table = await tableOf(db, venueId, token); // which table
  if (!table) throw httpError(404, 'This QR code is not linked to a table. Please order with your waiter.'); // unknown or old code
  if (!await current(db, venueId)) throw httpError(409, 'Ordering is closed right now. Please ask your waiter.'); // no business day open
  await db.query('select id from dining_table where id = $1 for update', [table.id]); // one request at a time per table, so the limit below holds
  const { rows: [{ waiting }] } = await db.query("select count(*) as waiting from guest_request where table_id = $1 and status = 'pending'", [table.id]); // already waiting
  if (waiting >= MAX_PENDING) throw httpError(429, 'Your earlier orders are still waiting for your waiter. Please wait until they are confirmed.'); // flood guard
  const ids = items.map((i) => i.menu_item_id); // what was chosen
  const { rows: found } = await db.query( // those items, from this venue's live menu
    `select i.id, i.name, i.sold_out from menu_item i join menu_category c on c.id = i.category_id -- item and its category
      where i.id = any($1::bigint[]) and c.venue_id = $2 and i.active`, // this venue, still on the menu
    [ids, venueId], // parameters
  ); // end of query
  if (found.length !== new Set(ids).size) throw httpError(404, 'Something in your order is no longer on the menu. Please reload the menu.'); // unknown or hidden item
  const sold = found.filter((i) => i.sold_out).map((i) => i.name); // sold out since the page loaded
  if (sold.length) throw httpError(409, `Sold out: ${sold.join(', ')}. Please remove it and send again.`, { sold_out: sold }); // name them
  const { rows: [req] } = await db.query( // store it; nothing is billed yet
    'insert into guest_request (venue_id, table_id, items) values ($1, $2, $3) returning key, status, created_at', // pending
    [venueId, table.id, JSON.stringify(items.map(({ menu_item_id, quantity }) => ({ menu_item_id, quantity })))], // only the fields we use
  ); // end of insert
  return req; // the guest keeps the key to follow it
}

// What the guest sees about one request: its state and items. Only by its random key.
export async function status(db, venueId, key) { // key from the guest's phone
  const { rows: [req] } = await db.query( // the request with its table
    `select r.status, r.created_at, r.decided_at, t.label as table_label, -- state and where
            (select json_agg(json_build_object('name', i.name, 'quantity', x.quantity) order by x.ord) -- items by name, as sent
               from jsonb_array_elements(r.items) with ordinality e(v, ord) -- each item in order
               cross join lateral (select (e.v->>'menu_item_id')::bigint as id, (e.v->>'quantity')::int as quantity, e.ord) x -- its fields
               join menu_item i on i.id = x.id) as items -- names from the menu
       from guest_request r join dining_table t on t.id = r.table_id -- the table
      where r.key = $1 and r.venue_id = $2`, // this hub's venue
    [key, venueId], // parameters
  ); // end of query
  if (!req) throw httpError(404, 'order not found'); // unknown key
  return req; // { status, items, ... }
}

// The waiters' queue: requests still waiting, oldest first, with names and prices.
export async function pending(db, venueId) { // venueId from the sign-in token
  const { rows } = await db.query( // requests with their items
    `select r.id, r.created_at, r.table_id, t.label as table_label, t.area, -- which table, since when
            json_agg(json_build_object('name', i.name, 'quantity', x.quantity, 'price_minor', i.price_minor, 'station', i.station, 'sold_out', i.sold_out) order by x.ord) as items, -- what they want
            sum(i.price_minor * x.quantity) as total_minor -- at today's menu prices
       from guest_request r join dining_table t on t.id = r.table_id -- the table
       cross join lateral jsonb_array_elements(r.items) with ordinality e(v, ord) -- each item
       cross join lateral (select (e.v->>'menu_item_id')::bigint as id, (e.v->>'quantity')::int as quantity, e.ord) x -- its fields
       join menu_item i on i.id = x.id -- names and prices
      where r.venue_id = $1 and r.status = 'pending' -- this venue's queue (partial index)
      group by r.id, t.id -- one row per request
      order by r.created_at`, // oldest first
    [venueId], // parameter
  ); // end of query
  return rows; // the queue
}

// Lock a waiting request of this venue, or throw.
async function lockPending(db, venueId, id) { // id from the URL
  const { rows: [req] } = await db.query('select * from guest_request where id = $1 and venue_id = $2 for update', [id, venueId]); // row lock: two waiters cannot both decide
  if (!req) throw httpError(404, 'guest order not found'); // unknown or another venue's
  if (req.status !== 'pending') throw httpError(409, `this guest order was already ${req.status}`); // someone was faster
  return req; // the locked request
}

// A waiter accepts: the items go on the table's bill (a new one if none is open) and straight to the kitchen and bar.
export async function accept(db, user, id) { // user: the accepting waiter
  const req = await lockPending(db, user.venueId, id); // still waiting
  const { rows: [open] } = await db.query("select id from orders where table_id = $1 and status = 'open'", [req.table_id]); // the table's bill, if any
  const orderId = open?.id ?? (await orders.open(db, user, req.table_id)).id; // add to it, or open one under this waiter
  const lines = []; // the guest's lines
  for (const item of req.items) lines.push(await orders.addLine(db, user, orderId, item)); // copies price and tax; a sold-out item refuses the whole accept
  await db.query("update order_line set status = 'sent' where id = any($1::bigint[])", [lines.map((l) => l.id)]); // send only these, not what the waiter has not sent yet
  await db.query("update guest_request set status = 'accepted', decided_at = now(), decided_by = $2, order_id = $3 where id = $1", [id, user.staffId, orderId]); // decided
  await db.query("insert into audit_log (staff_id, action, order_id, reason) values ($1, 'guest_order_accept', $2, $3)", [user.staffId, orderId, `guest request ${id}`]); // who accepted it
  return { order_id: orderId, table_id: req.table_id, sent: lines.length }; // for the waiter's screen
}

// A waiter declines: nothing is billed; the waiter goes to the table instead.
export async function decline(db, user, id) { // user: the declining waiter
  const req = await lockPending(db, user.venueId, id); // still waiting
  await db.query("update guest_request set status = 'declined', decided_at = now(), decided_by = $2 where id = $1", [id, user.staffId]); // decided
  await db.query("insert into audit_log (staff_id, action, reason) values ($1, 'guest_order_decline', $2)", [user.staffId, `guest request ${id}, table ${req.table_id}`]); // who declined it
  return { table_id: req.table_id }; // for the waiter's screen
}
