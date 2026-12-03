// Payments and fiscal receipts. An order takes any number of tenders; when fully paid it gets one fiscal receipt.
// The card terminal and fiscal printer drivers live outside this API and report back through result() and printed().
import { httpError } from '../errors.js'; // HTTP errors
import { lock, settle, TOTAL, HELD } from './orders.js'; // order lock, bill closing and money SQL
import { approve } from './staff.js'; // manager approval

// Take a tender. Cash is final at once; card starts 'pending' and its id is the terminal reference.
export async function pay(db, user, orderId, { method, amount_minor, tendered_minor, tip_minor = 0, idempotency_key }) { // body fields
  const { rows: [earlier] } = await db.query('select * from payment where idempotency_key = $1', [idempotency_key]); // a retry of the same tap?
  if (earlier && earlier.order_id !== orderId) throw httpError(422, 'idempotency_key was used for another order'); // client bug
  if (earlier) return { payment: earlier, receipt: null, replay: true }; // answer again, never charge twice
  const order = await lock(db, user.venueId, orderId); // lock the order
  if (order.status !== 'open') throw httpError(409, 'order is not open'); // paid or cancelled
  const { rows: [money] } = await db.query(`select ${TOTAL} - ${HELD} as due from orders o where o.id = $1`, [orderId]); // still owed; a card payment in flight counts as paid
  if (amount_minor > money.due) throw httpError(422, `amount exceeds the ${money.due} still due`, { due_minor: money.due }); // no overpaying
  const given = tendered_minor ?? amount_minor; // cash handed over
  if (method === 'cash' && given < amount_minor) throw httpError(422, 'tendered cash is less than the amount'); // not enough
  const { rows: [payment] } = await db.query( // store the tender
    `insert into payment (order_id, method, amount_minor, tip_minor, change_minor, status, idempotency_key) -- what and how
     values ($1, $2, $3, $4, $5, $6, $7) -- placeholders
     returning *`, // the stored tender
    [orderId, method, amount_minor, tip_minor, method === 'cash' ? given - amount_minor : 0, method === 'cash' ? 'approved' : 'pending', idempotency_key], // change on cash only
  ); // end of insert
  return { payment, receipt: await settle(db, orderId) }; // cash may finish the bill
}

// The card terminal reports an outcome. Resolving an 'unknown' payment needs a manager.
export async function result(db, user, paymentId, { status, approver }) { // status: approved, declined, unknown
  const { rows: [payment] } = await db.query( // the payment of this venue, locked
    `select p.* from payment p join orders o on o.id = p.order_id -- payment and its order
      where p.id = $1 and o.venue_id = $2 for update of p`, // this venue only
    [paymentId, user.venueId], // parameters
  ); // end of query
  if (!payment) throw httpError(404, 'payment not found'); // unknown id
  if (payment.status !== 'pending' && payment.status !== 'unknown') throw httpError(409, `payment is already ${payment.status}`); // final already
  // shortcut: staff key in the terminal's answer, trusted like cash and caught by the end-of-day terminal batch; the driver replaces this.
  const approverId = payment.status === 'unknown' ? await approve(db, user, approver) : null; // only an unknown outcome needs a manager, who checked with the bank
  await lock(db, user.venueId, payment.order_id); // serialise with other payments on the order
  const { rows: [updated] } = await db.query('update payment set status = $2 where id = $1 returning *', [paymentId, status]); // record the outcome
  if (approverId || status === 'approved') { // audit who recorded card money as taken, and any manager decision
    await db.query( // audit record
      "insert into audit_log (staff_id, approver_id, action, order_id, reason) values ($1, $2, 'payment_resolve', $3, $4)", // who, approver, what
      [user.staffId, approverId, payment.order_id, `${payment.status} -> ${status}`], // parameters
    ); // end of insert
  }
  return { payment: updated, receipt: await settle(db, payment.order_id) }; // the bill may now be paid
}

// Receipts not yet printed; the fiscal driver finishes these first after a restart.
export async function pendingReceipts(db, venueId) { // venueId from the token
  const { rows } = await db.query( // pending or unknown receipts of this venue
    `select r.* from fiscal_receipt r join orders o on o.id = r.order_id -- receipt and its order
      where o.venue_id = $1 and r.status in ('pending', 'unknown') -- not printed
      order by r.id`, // oldest first
    [venueId], // parameter
  ); // end of query
  return rows; // the queue
}

// The fiscal printer reports a receipt. 'unknown' means: ask the printer again before any reprint.
export async function printed(db, user, receiptId, { status, fiscal_number = null, approver }) { // status: printed or unknown
  // shortcut: a manager confirms the fiscal number until the fiscal printer driver reports it itself.
  const approverId = status === 'printed' ? await approve(db, user, approver) : null; // who confirmed the number
  const { rows: [receipt] } = await db.query( // only an unprinted receipt of this venue
    `update fiscal_receipt r set status = $3, fiscal_number = $4, -- outcome and legal number
            printed_at = case when $3 = 'printed' then now() end -- time printed
       from orders o -- its order
      where r.id = $1 and o.id = r.order_id and o.venue_id = $2 and r.status in ('pending', 'unknown') -- not printed yet
      returning r.*`, // updated receipt; printed without a number fails the schema's check (422)
    [receiptId, user.venueId, status, fiscal_number], // parameters
  ); // end of update
  if (!receipt) throw httpError(409, 'receipt not found or already printed'); // never twice
  if (approverId) await db.query( // audit record
    "insert into audit_log (staff_id, approver_id, action, order_id, reason) values ($1, $2, 'fiscal_printed', $3, $4)", // who, approver, what, number
    [user.staffId, approverId, receipt.order_id, fiscal_number], // parameters
  ); // end of insert
  return receipt; // the updated receipt
}
