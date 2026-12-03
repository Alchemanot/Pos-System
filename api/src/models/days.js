// Business days: orders book to the open day, even after midnight.
import { httpError } from '../errors.js'; // HTTP errors

// The venue's open day, or null.
export async function current(db, venueId) { // venueId from the sign-in token
  const { rows: [day] } = await db.query('select * from business_day where venue_id = $1 and closed_at is null', [venueId]); // at most one (unique index)
  return day ?? null; // null when closed
}

// Open a day; a second open day fails on the unique index (409).
export async function open(db, venueId, businessDate) { // businessDate: 'YYYY-MM-DD'
  const { rows: [day] } = await db.query( // insert the day
    'insert into business_day (venue_id, business_date) values ($1, $2) returning *', // closed_at stays null = open
    [venueId, businessDate], // parameters
  ); // end of insert
  return day; // the new day
}

// Close the open day, but never while anything is unfinished (REC-N-01).
export async function close(db, venueId) { // venueId from the sign-in token
  const day = await current(db, venueId); // the open day
  if (!day) throw httpError(409, 'no business day is open'); // nothing to close
  const { rows: [left] } = await db.query( // count what is still unfinished on this day
    `select (select count(*) from orders where business_day_id = $1 and status = 'open') as open_orders, -- unpaid orders
            (select count(*) from payment p join orders o on o.id = p.order_id -- card payments
              where o.business_day_id = $1 and p.status in ('pending', 'unknown')) as open_payments, -- still processing
            (select count(*) from fiscal_receipt r join orders o on o.id = r.order_id -- fiscal receipts
              where o.business_day_id = $1 and r.status in ('pending', 'unknown')) as open_receipts`, // not printed yet
    [day.id], // parameter
  ); // end of query
  if (left.open_orders || left.open_payments || left.open_receipts) throw httpError(409, 'the day still has unfinished work', left); // say what is left
  const { rows: [closed] } = await db.query('update business_day set closed_at = now() where id = $1 returning *', [day.id]); // close it
  return closed; // the closed day
}
