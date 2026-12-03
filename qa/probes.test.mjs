// QA probes for the API. Each test asserts the CORRECT behaviour, so a failing test is an open bug (see QA-REPORT.md).
// Run from the api folder: node --test ..\qa\probes.test.mjs   (needs the pos_qa database: see QA-REPORT.md)
import { test, after } from 'node:test'; // built-in test runner
import assert from 'node:assert/strict'; // assertions
import { randomUUID } from 'node:crypto'; // payment retry keys

const API = new URL('../api/', import.meta.url); // the api folder next to this one
process.env.DATABASE_URL = process.env.QA_DATABASE_URL ?? 'postgres://postgres@localhost:5433/pos_qa'; // throwaway QA database, never pos_test
process.env.POS_SECRET = 'qa-secret'; // token key for this run only
delete process.env.VENUE_ID; // two venues are created, so the hub must not be pinned

const { buildApp } = await import(new URL('src/app.js', API)); // the API under test
const { tx, pool } = await import(new URL('src/db.js', API)); // database helpers
const { seed, unseed } = await import(new URL('seed.js', API)); // demo data

const A = await tx(seed), B = await tx(seed); // venue A for most tests, venue B for cross-venue and day tests
const app = buildApp(); // in-process server, no port
after(async () => { for (const v of [A.venue, B.venue]) await tx((db) => unseed(db, v)); await app.close(); await pool.end(); }); // remove both venues, shut down

const tok = {}; // role -> token
const login = (staff_id, pin) => app.inject({ method: 'POST', url: '/login', payload: { staff_id, pin } }); // PIN sign-in
const call = (method, url, payload, as = 'waiter') => app.inject({ method, url, payload, headers: { authorization: `Bearer ${tok[as]}` } }); // signed-in request
const j = async (p, status) => { const r = await p; assert.equal(r.statusCode, status, `${r.statusCode} ${r.body}`); return r.json(); }; // check status, return JSON
const MGR = { staff_id: A.manager, pin: '2222' }; // venue A manager approval
const cash = (oid, amount, extra = {}) => call('POST', `/orders/${oid}/payments`, { method: 'cash', amount_minor: amount, idempotency_key: randomUUID(), ...extra }); // cash tender
const card = (oid, amount) => j(call('POST', `/orders/${oid}/payments`, { method: 'card', amount_minor: amount, idempotency_key: randomUUID() }), 201); // pending card tender
const get = (oid) => j(call('GET', `/orders/${oid}`), 200); // full order
async function order(items) { // counter order with these items, already sent
  const o = await j(call('POST', '/orders', {}), 201); // open it
  const ls = []; // its lines
  for (const id of items) ls.push(await j(call('POST', `/orders/${o.id}/lines`, { menu_item_id: id }), 201)); // add each item
  await j(call('POST', `/orders/${o.id}/send`), 200); // send to kitchen/bar
  return { o, ls }; // order and lines
}

test('setup: sign in, open a day in each venue', async () => { // shared state
  tok.waiter = (await j(login(A.waiter, '1111'), 200)).token; // venue A waiter
  tok.manager = (await j(login(A.manager, '2222'), 200)).token; // venue A manager
  tok.cashier = (await j(login(A.cashier, '3333'), 200)).token; // venue A cashier
  tok.bwaiter = (await j(login(B.waiter, '1111'), 200)).token; // venue B waiter
  await j(call('POST', '/days', { business_date: '2026-12-03' }), 201); // venue A day
  await j(call('POST', '/days', { business_date: '2026-12-03' }, 'bwaiter'), 201); // venue B day
}); // end of test

test('BUG-003 cash cannot be taken while a card payment for the full bill is pending', async () => { // overcharge
  const { o } = await order([A.beer]); // 150 MKD
  const c = await card(o.id, 15000); // card for the full bill, terminal working
  const r = await cash(o.id, 15000); // cashier also takes cash
  await call('PATCH', `/payments/${c.payment.id}`, { status: 'approved', approver: MGR }); // terminal approves
  const after = await get(o.id); // final state
  assert.equal(r.statusCode, 422, `cash accepted; guest paid ${after.paid_minor} for a ${after.total_minor} bill`); // must be refused
}); // end of test

test('BUG-004 void while a card is pending must not capture more than the receipt', async () => { // fiscal mismatch
  const { o, ls } = await order([A.beer, A.coffee]); // 230 MKD
  const c = await card(o.id, 23000); // card for the full bill
  const v = await call('POST', `/lines/${ls[0].id}/void`, { reason: 'complaint', approver: MGR }); // beer voided meanwhile
  await call('PATCH', `/payments/${c.payment.id}`, { status: 'approved', approver: MGR }); // terminal approves 230
  const after = await get(o.id); // final state
  assert.ok(v.statusCode !== 200 || after.paid_minor <= after.receipt.total_minor, `card took ${after.paid_minor}, receipt says ${after.receipt?.total_minor}`); // refuse the void or match
}); // end of test

test('BUG-001 void that drops the total below what was paid leaves no stuck order', async () => { // negative due
  const { o, ls } = await order([A.beer, A.coffee]); // 230 MKD
  await j(cash(o.id, 10000), 201); // first guest pays 100
  const v = await call('POST', `/lines/${ls[0].id}/void`, { reason: 'complaint', approver: MGR }); // beer voided: bill 80 < paid 100
  const after = await get(o.id); // state
  const pay = await cash(o.id, 1), cancel = await call('POST', `/orders/${o.id}/cancel`, undefined, 'manager'); // every way out
  assert.ok(v.statusCode !== 200 || after.status !== 'open', `void ${v.statusCode}, due ${after.due_minor}, pay ${pay.statusCode}, cancel ${cancel.statusCode}`); // refuse or resolve
}); // end of test

test('BUG-001 deleting an unsent line cannot drop the total below what was paid', async () => { // same, via delete
  const o = await j(call('POST', '/orders', {}), 201); // counter order
  const beer = await j(call('POST', `/orders/${o.id}/lines`, { menu_item_id: A.beer }), 201); // 150, not sent
  await j(call('POST', `/orders/${o.id}/lines`, { menu_item_id: A.coffee }), 201); // 80, not sent
  await j(cash(o.id, 10000), 201); // 100 paid
  const d = await call('DELETE', `/lines/${beer.id}`); // beer removed: bill 80 < paid 100
  assert.ok(d.statusCode !== 200 || (await get(o.id)).due_minor >= 0, 'negative due after delete'); // refuse or keep due >= 0
}); // end of test

test('BUG-002 void that leaves nothing due settles the bill', async () => { // due = 0 but open
  const { o, ls } = await order([A.kebab5, A.beer]); // 140 + 150
  await j(cash(o.id, 15000), 201); // 150 paid
  await j(call('POST', `/lines/${ls[0].id}/void`, { reason: 'complaint', approver: MGR }), 200); // kebab voided: due 0
  const after = await get(o.id); // state
  assert.equal(after.status, 'paid', `order still ${after.status} with due ${after.due_minor} and no receipt`); // must be paid with a receipt
}); // end of test

test('BUG-006 five wrong PINs from anyone must not lock the real person out', async () => { // unauthenticated lockout
  for (let i = 0; i < 5; i++) await login(B.cashier, '0000'); // anyone on the network
  assert.equal((await login(B.cashier, '3333')).statusCode, 200, 'staff member locked out by an anonymous caller'); // real PIN still works
}); // end of test

test('BUG-007 a deactivated staff member\'s token stops working', async () => { // stale sessions
  await tx((db) => db.query('update staff set active = false where id = $1', [A.cashier])); // cashier leaves
  const r = await call('GET', '/menu', undefined, 'cashier'); // their old token
  await tx((db) => db.query('update staff set active = true where id = $1', [A.cashier])); // restore for other tests
  assert.equal(r.statusCode, 401, 'token valid for up to 12 hours after deactivation'); // must be refused
}); // end of test

test('BUG-008 approver: wrong PIN and right-PIN-but-not-a-manager answer the same', async () => { // PIN oracle
  const { ls } = await order([A.coffee]); // a sent line
  const wrong = await call('POST', `/lines/${ls[0].id}/void`, { reason: 'xx', approver: { staff_id: A.cashier, pin: '0000' } }); // wrong PIN
  const right = await call('POST', `/lines/${ls[0].id}/void`, { reason: 'xx', approver: { staff_id: A.cashier, pin: '3333' } }); // colleague's real PIN
  assert.equal(wrong.statusCode, right.statusCode, 'the answer tells a waiter when a colleague\'s PIN is right'); // must not differ
}); // end of test

test('BUG-009 another venue\'s table: 404 without leaking its order id', async () => { // cross-venue leak
  await j(call('POST', '/orders', { table_id: B.tables[0] }, 'bwaiter'), 201); // venue B opens its table 1
  const r = await call('POST', '/orders', { table_id: B.tables[0] }); // venue A waiter tries B's table id
  assert.equal(r.statusCode, 404, r.body); // must look like an unknown table
}); // end of test

test('BUG-010 same retry key twice in parallel: one charge, the other replays', async () => { // concurrent retry
  const { o } = await order([A.coffee]); // 80 MKD
  const key = randomUUID(); // one tap
  const rs = await Promise.all([cash(o.id, 8000, { idempotency_key: key }), cash(o.id, 8000, { idempotency_key: key })]); // sent twice at once
  assert.deepEqual(rs.map((r) => r.statusCode).sort(), [200, 201], rs.map((r) => r.body).join(' | ')); // replay, not an error
}); // end of test

test('BUG-011 cash tip: change = tendered - amount - tip', async () => { // drawer balance
  const { o } = await order([A.coffee]); // 80 MKD
  const out = await j(cash(o.id, 8000, { tendered_minor: 10000, tip_minor: 1000 }), 201); // 100 handed over, 10 is the tip
  assert.equal(out.payment.change_minor, 1000, 'change ignores the tip, so the drawer is short by it'); // 10 back
}); // end of test

test('BUG-012 huge money values answer 4xx, not 500', async () => { // unbounded input
  const { o } = await order([A.coffee]); // 80 MKD
  const r1 = await cash(o.id, 8000, { tendered_minor: 1e20 }); // bigger than bigint
  const r2 = await cash(o.id, 8000, { tip_minor: 1e20 }); // same for the tip
  assert.ok(r1.statusCode < 500 && r2.statusCode < 500, `${r1.statusCode} ${r2.statusCode}`); // validation error, not a crash
}); // end of test

test('BUG-015 unknown route answers 404, even without a token', async () => { // misleading 401
  assert.equal((await app.inject({ method: 'GET', url: '/nope' })).statusCode, 404); // not "sign in with your PIN"
}); // end of test

test('BUG-016 missing web file answers 404', async () => { // 500 for a typo
  assert.equal((await app.inject({ method: 'GET', url: '/web/missing.js' })).statusCode, 404); // not an internal error
}); // end of test

test('BUG-013 after closing a day, an earlier business date cannot be opened', async () => { // back-dated sales
  for (const t of await j(call('GET', '/tables', undefined, 'bwaiter'), 200)) if (t.order_id) await j(call('POST', `/orders/${t.order_id}/cancel`, undefined, 'bwaiter'), 200); // clear venue B
  await j(call('POST', '/days/close', { approver: { staff_id: B.manager, pin: '2222' } }, 'bwaiter'), 200); // close 2026-12-03
  assert.notEqual((await call('POST', '/days', { business_date: '2026-11-01' }, 'bwaiter')).statusCode, 201, 'sales can be booked to a past date'); // must be refused
}); // end of test

test('passes today: parallel payments for the full bill, only one succeeds', async () => { // order lock works
  const { o } = await order([A.coffee]); // 80 MKD
  const rs = await Promise.all([cash(o.id, 8000), cash(o.id, 8000)]); // two cashiers at once
  assert.equal(rs.filter((r) => r.statusCode === 201).length, 1); // one charge
}); // end of test

test('passes today: impossible business date is refused', async () => { // date format check
  assert.equal((await call('POST', '/days', { business_date: '2026-02-30' }, 'bwaiter')).statusCode, 400); // 30 February
}); // end of test
