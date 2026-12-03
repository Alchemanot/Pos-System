// Demo venue for trying the API by hand (npm run seed) and for the tests.
// Staff PINs: waiter 1111, manager 2222, cashier 3333.
import { pathToFileURL } from 'node:url'; // to detect "run directly"
import { hashPin } from './src/auth.js'; // PIN hashing

// Insert one demo venue with tables, staff and a menu; returns the new ids.
export async function seed(db) { // db: a pg client inside a transaction
  const one = async (sql, params) => (await db.query(sql, params)).rows; // run a query, return its rows
  const [venue] = await one("insert into venue (name) values ('Бистро Демо') returning id"); // the venue
  const tables = await one( // six tables in two areas
    `insert into dining_table (venue_id, label, area) -- table rows
     select $1, n::text, case when n <= 4 then 'Main room' else 'Winter garden' end from generate_series(1, 6) n -- 1-4 inside, 5-6 garden
     returning id`, [venue.id]); // parameters
  const [waiter, manager, cashier] = await one( // three staff members with known PINs
    `insert into staff (venue_id, name, role, pin_hash) values -- staff rows
       ($1, 'Ана', 'waiter', $2), ($1, 'Марко', 'manager', $3), ($1, 'Елена', 'cashier', $4) -- name, role, PIN hash
     returning id`, [venue.id, hashPin('1111'), hashPin('2222'), hashPin('3333')]); // parameters
  const [grill, drinks] = await one( // two menu tabs
    `insert into menu_category (venue_id, name, sort_order) values ($1, 'Скара', 1), ($1, 'Пијалоци', 2) returning id`, [venue.id]); // categories
  const [kebab10, kebab5, pastrmajlija, beer, coffee] = await one( // menu items; each portion is its own item
    `insert into menu_item (category_id, name, price_minor, tax_rate_bp, station, allergens, sold_out) values -- items
       ($1, 'Ќебапи 10 парчиња', 25000, 1000, 'kitchen', null, false), -- 250 MKD, 10% VAT, allergens unknown
       ($1, 'Ќебапи 5 парчиња', 14000, 1000, 'kitchen', null, false), -- 140 MKD
       ($1, 'Пастрмајлија', 32000, 1000, 'kitchen', 'gluten, egg', true), -- sold out today
       ($2, 'Скопско 0.5', 15000, 1800, 'bar', 'gluten', false), -- 150 MKD, 18% VAT on alcohol
       ($2, 'Кафе', 8000, 1000, 'bar', null, false) -- 80 MKD
     returning id`, [grill.id, drinks.id]); // parameters
  const [kajmak] = await one( // one modifier
    "insert into menu_modifier (menu_item_id, name, price_delta_minor) values ($1, 'Кајмак', 5000) returning id", [kebab10.id]); // +50 MKD
  return { // ids the caller may need
    venue: venue.id, tables: tables.map((t) => t.id), waiter: waiter.id, manager: manager.id, cashier: cashier.id, // venue and people
    kebab10: kebab10.id, kebab5: kebab5.id, pastrmajlija: pastrmajlija.id, beer: beer.id, coffee: coffee.id, kajmak: kajmak.id, // menu
  }; // end of ids
}

// Delete one demo venue and everything in it (tests clean up after themselves). Refuses any other venue.
export async function unseed(db, venueId) { // db: a pg client inside a transaction
  const { rowCount } = await db.query("select 1 from venue where id = $1 and name = 'Бистро Демо' for update", [venueId]); // demo venues only: never a real one's fiscal records
  if (!rowCount) throw new Error(`venue ${venueId} is not a demo venue`); // stop before deleting anything
  const orders = 'select id from orders where venue_id = $1'; // this venue's orders
  for (const sql of [ // children before parents, following the foreign keys
    `delete from audit_log where order_id in (${orders}) or staff_id in (select id from staff where venue_id = $1)`, // audit rows
    `delete from fiscal_receipt where order_id in (${orders})`, // receipts
    `delete from payment where order_id in (${orders})`, // tenders
    `delete from order_line where order_id in (${orders})`, // items
    'delete from orders where venue_id = $1', // orders
    'delete from business_day where venue_id = $1', // trading days
    'delete from menu_modifier where menu_item_id in (select i.id from menu_item i join menu_category c on c.id = i.category_id where c.venue_id = $1)', // extras
    'delete from menu_item where category_id in (select id from menu_category where venue_id = $1)', // items
    'delete from menu_category where venue_id = $1', // tabs
    'delete from dining_table where venue_id = $1', // tables
    'delete from staff where venue_id = $1', // people
    'delete from venue where id = $1', // the venue itself
  ]) await db.query(sql, [venueId]); // run each delete
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) { // run as "npm run seed"
  const { tx, pool } = await import('./src/db.js'); // database helpers
  const ids = await tx(seed); // insert everything in one transaction
  console.log('Demo venue created. Sign in with POST /login {"staff_id": id, "pin": "..."}'); // how to use it
  console.log(`  waiter  staff_id ${ids.waiter}, PIN 1111`); // waiter login
  console.log(`  manager staff_id ${ids.manager}, PIN 2222`); // manager login
  console.log(`  cashier staff_id ${ids.cashier}, PIN 3333`); // cashier login
  console.log(`Put VENUE_ID=${ids.venue} in .env so the sign-in screen shows only this venue.`); // pin the hub to it
  await pool.end(); // let the process exit
}
