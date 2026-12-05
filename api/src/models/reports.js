// Manager report for one business day: sales, payments, items, staff, voids and open bills.
import { TOTAL, PAID } from './orders.js'; // bill total and approved payments, the same SQL the bills use

// Report on the open day, or on the last closed one when none is open; null before the first day.
export async function day(db, venueId) { // venueId from the sign-in token
  const { rows: [d] } = await db.query( // which day
    `select * from business_day where venue_id = $1 -- this venue's days
      order by closed_at is null desc, opened_at desc limit 1`, // the open one first, else the newest
    [venueId], // parameter
  ); // end of query
  const { rows: links } = await db.query('select label, area, guest_token from dining_table where venue_id = $1 order by area, label', [venueId]); // one QR code per table
  // shortcut: a table's QR secret never changes; add a "new codes" button if a printed code leaks.
  if (!d) return { day: null, guest_links: links }; // nothing traded yet, but the codes can be printed
  const q = async (sql) => (await db.query(sql, [d.id])).rows; // every query below takes the day id as $1
  const bills = `select o.*, ${TOTAL} as total from orders o where o.business_day_id = $1`; // the day's orders with their totals
  const [[totals], pays, items, staff, voids, open] = await Promise.all([ // one client runs them one after another
    q(`select count(*) filter (where status = 'paid') as paid_bills, -- settled bills
              coalesce(sum(total) filter (where status = 'paid'), 0) as sales_minor, -- what they came to
              count(*) filter (where status = 'open') as open_bills, -- still at the tables
              coalesce(sum(total) filter (where status = 'open'), 0) as open_minor, -- what they come to so far
              count(*) filter (where status = 'cancelled') as cancelled_bills -- freed without a sale
         from (${bills}) b`), // per order
    q(`select p.method, -- cash or card
              coalesce(sum(p.amount_minor) filter (where p.status = 'approved'), 0) as amount_minor, -- money taken
              coalesce(sum(p.tip_minor) filter (where p.status = 'approved'), 0) as tips_minor, -- tips, kept apart from sales
              count(*) filter (where p.status in ('pending', 'unknown')) as in_flight -- card payments not finished
         from payment p join orders o on o.id = p.order_id -- tenders of the day's orders
        where o.business_day_id = $1 -- this day
        group by p.method`), // one row per method
    q(`select l.name, l.station, -- dish or drink
              sum(l.quantity) as quantity, -- how many
              sum(l.unit_price_minor * l.quantity) as sales_minor -- what they brought in
         from order_line l join orders o on o.id = l.order_id -- lines of the day's orders
        where o.business_day_id = $1 and o.status <> 'cancelled' -- real orders only
          and l.status not in ('new', 'voided') -- sent to the kitchen or bar, and not taken back
        group by l.name, l.station -- per item
        order by quantity desc, sales_minor desc limit 10`), // best sellers first
    q(`select s.id, s.name, s.role, -- who opened the bills
              count(*) filter (where b.status = 'paid') as paid_bills, -- bills settled
              coalesce(sum(b.total) filter (where b.status = 'paid'), 0) as sales_minor, -- their value
              count(*) filter (where b.status = 'open') as open_bills -- still open
         from (${bills}) b join staff s on s.id = b.staff_id -- per staff member
        group by s.id -- one row each
        order by sales_minor desc, s.name`), // biggest first
    q(`select l.id, l.name, l.quantity, l.unit_price_minor * l.quantity as amount_minor, l.void_reason, -- what was taken back and why
              t.label as table_label, o.id as order_id, -- where
              v.name as voided_by, a.name as approved_by -- who did it and who approved
         from order_line l join orders o on o.id = l.order_id -- lines of the day's orders
         left join dining_table t on t.id = o.table_id -- counter orders have no table
         join staff v on v.id = l.voided_by join staff a on a.id = l.void_approved_by -- names; a void always has both
        where o.business_day_id = $1 and l.status = 'voided' -- this day's voids
        order by l.id desc`), // newest first
    q(`select o.id, t.label as table_label, s.name as waiter, o.opened_at, -- which bill, whose, since when
              ${TOTAL} as total_minor, ${PAID} as paid_minor -- what it comes to and what is paid
         from orders o left join dining_table t on t.id = o.table_id join staff s on s.id = o.staff_id -- names
        where o.business_day_id = $1 and o.status = 'open' -- still open
        order by o.opened_at`), // oldest first
  ]); // end of queries
  const method = (m) => pays.find((p) => p.method === m) ?? { amount_minor: 0, tips_minor: 0, in_flight: 0 }; // a method nobody used counts zero
  const [cash, card] = [method('cash'), method('card')]; // the two methods
  return { // the report
    day: d, // which day
    totals: { ...totals, void_count: voids.length, void_minor: voids.reduce((a, v) => a + v.amount_minor, 0) }, // headline numbers
    payments: { cash_minor: cash.amount_minor, card_minor: card.amount_minor, tips_minor: cash.tips_minor + card.tips_minor, card_in_flight: card.in_flight }, // money by method
    top_items: items, staff, voids, open_bills: open, guest_links: links, // the lists
  }; // end of report
}
