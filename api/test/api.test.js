// End-to-end test: one full service on the demo venue, against the database from db\run.ps1.
import { test, after } from 'node:test'; // built-in test runner
import assert from 'node:assert/strict'; // assertions
import { randomUUID } from 'node:crypto'; // payment retry keys

process.env.DATABASE_URL ??= 'postgres://postgres@localhost:5433/pos_test'; // test database unless .env says otherwise
process.env.POS_SECRET ??= 'test-secret'; // token key for the test
delete process.env.VENUE_ID; // the test venue is new each run, so the hub must not be pinned to the one in .env

const { buildApp } = await import('../src/app.js'); // load after env is set
const { tx, pool } = await import('../src/db.js'); // database helpers
const { seed, unseed } = await import('../seed.js'); // demo data

const ids = await tx(seed); // a fresh demo venue for this run
const app = buildApp(); // the API under test
after(async () => { await tx((db) => unseed(db, ids.venue)); await app.close(); await pool.end(); }); // remove the run's venue, then shut down

const token = {}; // role -> token
const call = (method, url, payload, as = 'waiter') => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token[as]}` } }); // signed-in request
const ok = (res, status) => { assert.equal(res.statusCode, status, res.body); return res.json(); }; // check status, return JSON
const s = {}; // state shared by the steps (they run in order)

test('PIN sign-in', async () => { // login
  const login = (staff_id, pin) => app.inject({ method: 'POST', url: '/login', payload: { staff_id, pin } }); // sign-in call
  assert.equal((await login(ids.waiter, '9999')).statusCode, 401); // wrong PIN
  token.waiter = ok(await login(ids.waiter, '1111'), 200).token; // waiter
  token.manager = ok(await login(ids.manager, '2222'), 200).token; // manager
  assert.equal((await app.inject({ method: 'GET', url: '/menu' })).statusCode, 401); // no token, no data
  process.env.VENUE_ID = String(ids.venue); // hub pinned to this run's venue
  const roster = (await app.inject({ method: 'GET', url: '/staff' })).json(); // the PIN screen
  assert.deepEqual(roster.map((x) => x.name).sort(), ['Ана', 'Елена', 'Марко']); // only this venue's three, even with other venues in the database
  process.env.VENUE_ID = '-1'; // a hub for some other venue
  assert.equal((await login(ids.waiter, '1111')).statusCode, 401); // this venue's waiter cannot sign in there
  delete process.env.VENUE_ID; // unpinned again for the other tests
}); // end of test

test('day opens once; orders need it', async () => { // business day
  assert.equal((await call('POST', '/orders', {})).statusCode, 409); // no open day yet
  assert.equal(ok(await call('POST', '/days', { business_date: '2026-12-03' }), 201).business_date, '2026-12-03'); // open; the date comes back unshifted by time zone
  assert.equal((await call('POST', '/days', { business_date: '2026-12-04' })).statusCode, 409); // only one open day
}); // end of test

test('menu and one order per table', async () => { // ordering basics
  const menu = ok(await call('GET', '/menu'), 200); // the menu
  assert.deepEqual(menu.map((c) => c.name), ['Предјадења', 'Скара', 'Салати', 'Прилози', 'Пијалоци', 'Вино и ракија']); // six tabs, kitchen before bar
  assert.equal(menu.flatMap((c) => c.items).length, 30); // 5 original items + 25 from addMenu
  s.order = ok(await call('POST', '/orders', { table_id: ids.tables[0] }), 201); // open table 1
  const again = await call('POST', '/orders', { table_id: ids.tables[0] }); // second waiter
  assert.equal(again.statusCode, 409); // refused
  assert.equal(again.json().details.order_id, s.order.id); // pointed at the live order
}); // end of test

test('lines copy the price; sold-out items are refused', async () => { // snapshot + 86
  const soldOut = await call('POST', `/orders/${s.order.id}/lines`, { menu_item_id: ids.pastrmajlija }); // sold out
  assert.equal(soldOut.statusCode, 409); // refused
  assert.ok(soldOut.json().details.alternatives.length > 0); // alternatives offered
  s.line1 = ok(await call('POST', `/orders/${s.order.id}/lines`, { menu_item_id: ids.kebab10, modifier_ids: [ids.kajmak] }), 201); // kebab + kajmak
  assert.equal(s.line1.unit_price_minor, 30000); // 250 + 50 MKD
  assert.equal(s.line1.modifiers, 'Кајмак'); // modifier copied
  s.line2 = ok(await call('POST', `/orders/${s.order.id}/lines`, { menu_item_id: ids.beer, quantity: 2 }), 201); // two beers
  const draft = ok(await call('POST', `/orders/${s.order.id}/lines`, { menu_item_id: ids.coffee }), 201); // coffee, then cancelled
  ok(await call('DELETE', `/lines/${draft.id}`), 200); // unsent: can be deleted
  assert.equal((await call('POST', `/orders/${s.order.id}/lines`, { menu_item_id: ids.kebab5, modifier_ids: [ids.kajmak] })).statusCode, 422); // kajmak is not offered on this item
}); // end of test

test('send once, kitchen and bar see their lines', async () => { // routing
  assert.equal(ok(await call('POST', `/orders/${s.order.id}/send`), 200).sent.length, 2); // both lines sent
  assert.equal(ok(await call('POST', `/orders/${s.order.id}/send`), 200).sent.length, 0); // double tap sends nothing more
  assert.ok(ok(await call('GET', '/kitchen?station=kitchen'), 200).some((l) => l.id === s.line1.id)); // kebab on the kitchen screen
  assert.ok(ok(await call('GET', '/kitchen?station=bar'), 200).some((l) => l.id === s.line2.id)); // beer on the bar screen
  assert.equal((await call('DELETE', `/lines/${s.line1.id}`)).statusCode, 409); // sent: cannot be deleted
}); // end of test

test('void needs a manager and is audited', async () => { // voids
  ok(await call('PATCH', `/lines/${s.line1.id}`, { status: 'preparing' }), 200); // kitchen starts
  assert.equal((await call('PATCH', `/lines/${s.line1.id}`, { status: 'served' })).statusCode, 409); // cannot skip ready
  assert.equal((await call('POST', `/lines/${s.line1.id}/void`, { reason: 'complaint' })).statusCode, 403); // waiter alone cannot void
  const voided = ok(await call('POST', `/lines/${s.line1.id}/void`, { reason: 'complaint', approver: { staff_id: ids.manager, pin: '2222' } }), 200); // with manager PIN
  assert.equal(voided.void_approved_by, ids.manager); // approver recorded
  const audit = await tx((db) => db.query("select * from audit_log where order_id = $1 and action = 'void'", [s.order.id])); // audit row
  assert.equal(audit.rows[0].approver_id, ids.manager); // who approved
}); // end of test

test('cancel only an order that bills nothing', async () => { // free a table whose items were all voided
  const refused = await call('POST', `/orders/${s.order.id}/cancel`); // the beers were sent and not voided
  assert.equal(refused.statusCode, 409); // refused
  assert.equal(refused.json().details.live_lines, 1); // says what is left
  const empty = ok(await call('POST', '/orders', { table_id: ids.tables[1] }), 201); // table 2
  ok(await call('POST', `/orders/${empty.id}/lines`, { menu_item_id: ids.coffee }), 201); // coffee, never sent
  const sent = ok(await call('POST', `/orders/${empty.id}/lines`, { menu_item_id: ids.beer }), 201); // beer, sent then voided
  ok(await call('POST', `/orders/${empty.id}/send`), 200); // both go to the bar
  ok(await call('POST', `/lines/${sent.id}/void`, { reason: 'guest left', approver: { staff_id: ids.manager, pin: '2222' } }), 200); // beer voided
  assert.equal((await call('POST', `/orders/${empty.id}/cancel`)).statusCode, 409); // the coffee was sent too: still refused
  const [coffee] = ok(await call('GET', `/orders/${empty.id}`), 200).lines.filter((l) => l.status === 'sent'); // the coffee
  ok(await call('POST', `/lines/${coffee.id}/void`, { reason: 'guest left', approver: { staff_id: ids.manager, pin: '2222' } }), 200); // voided too
  const cancelled = ok(await call('POST', `/orders/${empty.id}/cancel`), 200); // nothing left to bill
  assert.equal(cancelled.status, 'cancelled'); // closed
  assert.equal((await call('POST', `/orders/${empty.id}/cancel`)).statusCode, 409); // not twice
  const audit = await tx((db) => db.query("select * from audit_log where order_id = $1 and action = 'cancel'", [empty.id])); // audit row
  assert.equal(audit.rows[0].staff_id, ids.waiter); // who cancelled
  const reopened = ok(await call('POST', '/orders', { table_id: ids.tables[1] }), 201); // the table is free again
  assert.equal(ok(await call('POST', `/orders/${reopened.id}/cancel`), 200).status, 'cancelled'); // an empty order cancels at once, so the day can close
}); // end of test

test('cash + card, no double charge, one fiscal receipt', async () => { // payments
  for (const status of ['preparing', 'ready', 'served']) ok(await call('PATCH', `/lines/${s.line2.id}`, { status }), 200); // beers served
  assert.equal(ok(await call('GET', `/orders/${s.order.id}`), 200).due_minor, 30000); // 2 x 150 MKD; voided kebab is free
  const cash = ok(await call('POST', `/orders/${s.order.id}/payments`, { method: 'cash', amount_minor: 10000, tendered_minor: 20000, idempotency_key: randomUUID() }), 201); // cash part
  assert.equal(cash.payment.change_minor, 10000); // change on cash
  const key = randomUUID(); // one key for the card tap
  const card = ok(await call('POST', `/orders/${s.order.id}/payments`, { method: 'card', amount_minor: 20000, idempotency_key: key }), 201); // card part
  const retry = ok(await call('POST', `/orders/${s.order.id}/payments`, { method: 'card', amount_minor: 20000, idempotency_key: key }), 200); // slow-Wi-Fi retry
  assert.equal(retry.payment.id, card.payment.id); // same payment, not a second charge
  ok(await call('PATCH', `/payments/${card.payment.id}`, { status: 'unknown' }), 200); // terminal unreachable
  const blocked = await call('POST', '/days/close', {}, 'manager'); // try to close the day now
  assert.equal(blocked.statusCode, 409); // refused: payment still unknown
  assert.equal((await call('PATCH', `/payments/${card.payment.id}`, { status: 'approved' })).statusCode, 403); // waiter cannot resolve unknown
  const done = ok(await call('PATCH', `/payments/${card.payment.id}`, { status: 'approved', approver: { staff_id: ids.manager, pin: '2222' } }), 200); // manager confirmed
  assert.equal(done.receipt.total_minor, 30000); // receipt for the full bill
  s.receipt = done.receipt; // for the next step
  assert.equal(ok(await call('GET', '/tables'), 200).find((t) => t.id === ids.tables[0]).order_id, null); // table is free
}); // end of test

test('card money in flight and voids never leave bill and payments apart', async () => { // QA BUG-001 to BUG-005
  const mgr = { staff_id: ids.manager, pin: '2222' }; // manager approval
  const pay = (oid, method, amount_minor) => call('POST', `/orders/${oid}/payments`, { method, amount_minor, idempotency_key: randomUUID() }); // one tender
  const o = ok(await call('POST', '/orders', {}), 201); // counter order
  const beer = ok(await call('POST', `/orders/${o.id}/lines`, { menu_item_id: ids.beer }), 201); // 150 MKD
  const kebab = ok(await call('POST', `/orders/${o.id}/lines`, { menu_item_id: ids.kebab5 }), 201); // 140 MKD
  ok(await call('POST', `/orders/${o.id}/send`), 200); // to kitchen and bar
  const card = ok(await pay(o.id, 'card', 29000), 201); // card for the whole bill, terminal working
  assert.equal((await pay(o.id, 'cash', 100)).statusCode, 422); // BUG-003: nothing left to take while the card is in flight
  assert.equal((await call('POST', `/lines/${beer.id}/void`, { reason: 'complaint', approver: mgr })).statusCode, 409); // BUG-004: the card would exceed the bill
  ok(await call('PATCH', `/payments/${card.payment.id}`, { status: 'declined' }), 200); // a decline needs no manager
  ok(await pay(o.id, 'cash', 15000), 201); // 150 cash instead
  assert.equal((await call('DELETE', `/lines/${beer.id}`)).statusCode, 409); // sent: void, not delete
  assert.equal((await call('POST', `/lines/${beer.id}/void`, { reason: 'complaint', approver: mgr })).statusCode, 409); // BUG-001: 140 left would be below 150 paid
  ok(await call('POST', `/lines/${kebab.id}/void`, { reason: 'complaint', approver: mgr }), 200); // 150 left = 150 paid
  const after = ok(await call('GET', `/orders/${o.id}`), 200); // the bill
  assert.equal(after.status, 'paid'); // BUG-002: nothing due, so the bill closed
  assert.equal(after.receipt.total_minor, 15000); // with its one receipt
  const o2 = ok(await call('POST', '/orders', {}), 201); // another counter order
  ok(await call('POST', `/orders/${o2.id}/lines`, { menu_item_id: ids.beer }), 201); // 150 MKD
  const card2 = ok(await pay(o2.id, 'card', 15000), 201); // card for it
  assert.equal(ok(await call('PATCH', `/payments/${card2.payment.id}`, { status: 'approved' }), 200).receipt.total_minor, 15000); // the waiter records the terminal's approval, no manager
  const audit = await tx((db) => db.query("select * from audit_log where order_id = $1 and action = 'payment_resolve'", [o2.id])); // audit row
  assert.equal(audit.rows[0].approver_id, null); // no manager involved, but the waiter who recorded it is on file
}); // end of test

test('fiscal receipt prints once, then the day closes', async () => { // fiscal + day close
  const pending = ok(await call('GET', '/receipts/pending'), 200); // waiting for the printer
  assert.ok(pending.some((r) => r.id === s.receipt.id)); // this bill's receipt is queued
  assert.equal((await call('PATCH', `/receipts/${s.receipt.id}`, { status: 'printed', fiscal_number: '000001' })).statusCode, 403); // a waiter alone cannot confirm a number
  assert.equal((await call('PATCH', `/receipts/${s.receipt.id}`, { status: 'printed' }, 'manager')).statusCode, 422); // printed needs its number
  ok(await call('PATCH', `/receipts/${s.receipt.id}`, { status: 'printed', fiscal_number: '000001' }, 'manager'), 200); // printer confirmed
  assert.equal((await call('PATCH', `/receipts/${s.receipt.id}`, { status: 'printed', fiscal_number: '000002' }, 'manager')).statusCode, 409); // never twice
  for (const r of pending.filter((x) => x.id !== s.receipt.id)) ok(await call('PATCH', `/receipts/${r.id}`, { status: 'printed', fiscal_number: `X${r.id}` }, 'manager'), 200); // the other bills' receipts
  assert.equal((await call('POST', '/days/close', {})).statusCode, 403); // waiter cannot close
  assert.ok(ok(await call('POST', '/days/close', {}, 'manager'), 200).closed_at); // manager closes
}); // end of test

test('a locked-out PIN says so instead of "wrong PIN"', async () => { // lockout message
  const login = (pin) => app.inject({ method: 'POST', url: '/login', payload: { staff_id: ids.cashier, pin } }); // cashier sign-in; no other test uses her
  for (let i = 0; i < 4; i++) assert.equal((await login('9999')).statusCode, 401); // four wrong PINs: still just wrong
  assert.equal((await login('9999')).statusCode, 429); // the fifth locks her out
  const locked = await login('3333'); // even the right PIN during the lockout
  assert.equal(locked.statusCode, 429); // refused
  assert.match(locked.json().error, /try again in 5 min/i); // and the screen can say why and for how long
}); // end of test

test('day report: managers only, numbers match the service above', async () => { // manager screen
  assert.equal((await call('GET', '/reports/day')).statusCode, 403); // a waiter cannot see it
  const r = ok(await call('GET', '/reports/day', undefined, 'manager'), 200); // the closed day: nothing newer is open
  assert.ok(r.day.closed_at); // the day the tests just closed
  assert.equal(r.totals.paid_bills, 3); // table 1 and two counter orders
  assert.equal(r.totals.sales_minor, 60000); // 300 + 150 + 150 MKD
  assert.equal(r.payments.cash_minor + r.payments.card_minor, r.totals.sales_minor); // every denar of sales is a payment
  assert.deepEqual([r.payments.cash_minor, r.payments.card_minor], [25000, 35000]); // 100 + 150 cash, 200 + 150 card; the declined card is not counted
  assert.equal(r.totals.open_bills, 0); // the day could only close with none
  assert.equal(r.voids.length, 4); // kebab, beer and coffee on the cancelled order, kebab on the counter order
  assert.ok(r.voids.every((v) => v.voided_by && v.approved_by === 'Марко' && v.void_reason)); // who, approver and why on every void
  assert.equal(r.top_items[0].name, 'Скопско 0.5'); // beer sold most: 2 + 1 + 1
  assert.equal(r.staff.find((x) => x.name === 'Ана').paid_bills, 3); // the waiter opened all three
}); // end of test

test('guest menu: public, and only this hub\'s venue', async () => { // QR menu
  process.env.VENUE_ID = String(ids.venue); // hub pinned to this run's venue
  const guest = await app.inject({ method: 'GET', url: '/guest/menu' }); // no token
  assert.equal(guest.statusCode, 200); // public
  assert.equal(guest.json().venue, 'Бистро Демо'); // the venue's name for the header
  assert.equal(guest.json().menu.length, 6); // every tab
  assert.ok(guest.json().menu.flatMap((c) => c.items).find((i) => i.name === 'Пастрмајлија').sold_out); // sold-out items are flagged, not hidden
  delete process.env.VENUE_ID; // a hub serving no particular venue
  assert.equal((await app.inject({ method: 'GET', url: '/guest/menu' })).statusCode, 404); // has no guest menu to show
  assert.equal((await app.inject({ method: 'GET', url: '/guest' })).statusCode, 200); // the page itself is served
}); // end of test

test('guest orders from the table QR code; a waiter accepts or declines', async () => { // guest ordering
  process.env.VENUE_ID = String(ids.venue); // hub pinned to this run's venue
  ok(await call('POST', '/days', { business_date: '2026-12-04' }), 201); // the earlier day is closed: open the next one
  const links = ok(await call('GET', '/reports/day', undefined, 'manager'), 200).guest_links; // QR codes, managers only
  const t = links.find((l) => l.label === '2').guest_token; // table 2's secret
  const guest = (method, url, payload) => app.inject({ method, url, payload }); // no token: a guest's phone
  const menu = ok(await guest('GET', `/guest/menu?t=${t}`), 200); // the menu with the table
  assert.deepEqual([menu.table.label, menu.ordering], ['2', true]); // ordering is on
  assert.equal(ok(await guest('GET', '/guest/menu'), 200).table, null); // no code: browse only
  assert.equal((await guest('POST', '/guest/requests', { t: '0'.repeat(32), items: [{ menu_item_id: ids.beer, quantity: 1 }] })).statusCode, 404); // made-up code
  assert.equal((await guest('POST', '/guest/requests', { t, items: [{ menu_item_id: ids.pastrmajlija, quantity: 1 }] })).statusCode, 409); // sold out
  const sent = ok(await guest('POST', '/guest/requests', { t, items: [{ menu_item_id: ids.kebab10, quantity: 2 }, { menu_item_id: ids.beer, quantity: 1 }] }), 201); // the guest's order
  assert.equal(ok(await guest('GET', `/guest/requests/${sent.key}`), 200).status, 'pending'); // waiting for a waiter
  const queue = ok(await call('GET', '/guest-requests'), 200); // the waiter's screen
  assert.equal(queue.length, 1); // one waiting
  assert.deepEqual([queue[0].table_label, queue[0].total_minor], ['2', 65000]); // 2 x 250 + 150 MKD
  const order = ok(await call('POST', '/orders', { table_id: ids.tables[1] }), 201); // meanwhile the waiter started a bill on table 2
  const own = ok(await call('POST', `/orders/${order.id}/lines`, { menu_item_id: ids.coffee }), 201); // and wrote a coffee, not sent yet
  const accepted = ok(await call('POST', `/guest-requests/${queue[0].id}/accept`), 200); // accept
  assert.deepEqual([accepted.order_id, accepted.sent], [order.id, 2]); // onto the same bill, two lines
  const lines = ok(await call('GET', `/orders/${order.id}`), 200).lines; // the bill
  assert.deepEqual(lines.map((l) => [l.name, l.status]), [['Кафе', 'new'], ['Ќебапи 10 парчиња', 'sent'], ['Скопско 0.5', 'sent']]); // guest lines sent, the waiter's coffee left alone
  assert.equal(lines.find((l) => l.id === own.id).status, 'new'); // still the waiter's to send
  assert.ok(ok(await call('GET', '/kitchen?station=kitchen'), 200).some((l) => l.order_id === order.id)); // the kitchen sees the kebabs
  assert.equal((await call('POST', `/guest-requests/${queue[0].id}/accept`)).statusCode, 409); // a second waiter cannot accept it again
  assert.equal(ok(await guest('GET', `/guest/requests/${sent.key}`), 200).status, 'accepted'); // the guest sees it
  const again = ok(await guest('POST', '/guest/requests', { t, items: [{ menu_item_id: ids.coffee, quantity: 1 }] }), 201); // another order
  const [waiting] = ok(await call('GET', '/guest-requests'), 200); // in the queue
  ok(await call('POST', `/guest-requests/${waiting.id}/decline`), 200); // the waiter goes to the table instead
  assert.equal(ok(await guest('GET', `/guest/requests/${again.key}`), 200).status, 'declined'); // the guest sees it
  assert.equal(ok(await call('GET', `/orders/${order.id}`), 200).lines.length, 3); // nothing added to the bill
  for (let i = 0; i < 3; i++) ok(await guest('POST', '/guest/requests', { t, items: [{ menu_item_id: ids.coffee, quantity: 1 }] }), 201); // three waiting
  assert.equal((await guest('POST', '/guest/requests', { t, items: [{ menu_item_id: ids.coffee, quantity: 1 }] })).statusCode, 429); // a fourth waits for the waiter
  delete process.env.VENUE_ID; // unpinned again
}); // end of test
