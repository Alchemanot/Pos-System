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
    `insert into menu_category (venue_id, name, sort_order) values ($1, 'Скара', 2), ($1, 'Пијалоци', 5) returning id`, [venue.id]); // categories; addMenu fills the gaps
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
  await addMenu(db, venue.id, grill.id, drinks.id); // the rest of the menu
  return { // ids the caller may need
    venue: venue.id, tables: tables.map((t) => t.id), waiter: waiter.id, manager: manager.id, cashier: cashier.id, // venue and people
    kebab10: kebab10.id, kebab5: kebab5.id, pastrmajlija: pastrmajlija.id, beer: beer.id, coffee: coffee.id, kajmak: kajmak.id, // menu
  }; // end of ids
}

// The rest of the demo menu, so the ordering, kitchen and bar screens look like a real shift.
// Prices in denars x100, tax-inclusive. VAT: 18% on alcohol, 10% on food and soft drinks.
export async function addMenu(db, venueId, grillId, drinksId) { // grillId, drinksId: the 'Скара' and 'Пијалоци' tabs
  const { rows: [starters, salads, sides, wine] } = await db.query( // four more tabs, between and after the first two
    `insert into menu_category (venue_id, name, sort_order) values -- tabs
       ($1, 'Предјадења', 1), ($1, 'Салати', 3), ($1, 'Прилози', 4), ($1, 'Вино и ракија', 6) -- Скара is 2, Пијалоци 5
     returning id`, [venueId]); // parameters
  await db.query( // the items
    `insert into menu_item (category_id, name, price_minor, tax_rate_bp, station, allergens) values -- kitchen first
       ($1, 'Ајвар', 12000, 1000, 'kitchen', null), -- roasted pepper spread
       ($1, 'Таратор', 15000, 1000, 'kitchen', 'milk, nuts'), -- yoghurt and cucumber
       ($1, 'Пинџур', 13000, 1000, 'kitchen', null), -- pepper and tomato spread
       ($1, 'Сирење', 16000, 1000, 'kitchen', 'milk'), -- white cheese
       ($2, 'Плескавица', 26000, 1000, 'kitchen', 'gluten'), -- grilled patty
       ($2, 'Пилешки стек', 29000, 1000, 'kitchen', null), -- chicken breast
       ($2, 'Свинска вешалица', 38000, 1000, 'kitchen', null), -- pork neck
       ($2, 'Колбаси', 24000, 1000, 'kitchen', 'gluten'), -- grilled sausages
       ($3, 'Шопска салата', 18000, 1000, 'kitchen', 'milk'), -- tomato, cucumber, cheese
       ($3, 'Овчарска салата', 20000, 1000, 'kitchen', 'milk, egg'), -- with ham and egg
       ($3, 'Зелена салата', 12000, 1000, 'kitchen', null), -- lettuce
       ($4, 'Помфрит', 12000, 1000, 'kitchen', null), -- fries
       ($4, 'Печени пиперки', 13000, 1000, 'kitchen', null), -- roasted peppers
       ($4, 'Леб', 4000, 1000, 'kitchen', 'gluten'), -- bread
       ($5, 'Чај', 7000, 1000, 'bar', null), -- then the bar: tea
       ($5, 'Еспресо', 7000, 1000, 'bar', null), -- espresso
       ($5, 'Кока-Кола 0.25', 10000, 1000, 'bar', null), -- cola
       ($5, 'Сок од портокал', 13000, 1000, 'bar', null), -- orange juice
       ($5, 'Минерална вода 0.25', 8000, 1000, 'bar', null), -- sparkling water
       ($5, 'Скопско 0.33', 12000, 1800, 'bar', 'gluten'), -- small beer
       ($6, 'Црно вино чаша', 18000, 1800, 'bar', 'sulphites'), -- red wine by the glass
       ($6, 'Бело вино чаша', 18000, 1800, 'bar', 'sulphites'), -- white wine by the glass
       ($6, 'Вино шише 0.75', 90000, 1800, 'bar', 'sulphites'), -- a bottle
       ($6, 'Лозова ракија', 12000, 1800, 'bar', null), -- grape rakija
       ($6, 'Сливова ракија', 12000, 1800, 'bar', null) -- plum rakija
    `, [starters.id, grillId, salads.id, sides.id, drinksId, wine.id]); // tab ids
}

// Delete one demo venue and everything in it (tests clean up after themselves). Refuses any other venue.
export async function unseed(db, venueId) { // db: a pg client inside a transaction
  const { rowCount } = await db.query("select 1 from venue where id = $1 and name = 'Бистро Демо' for update", [venueId]); // demo venues only: never a real one's fiscal records
  if (!rowCount) throw new Error(`venue ${venueId} is not a demo venue`); // stop before deleting anything
  const orders = 'select id from orders where venue_id = $1'; // this venue's orders
  for (const sql of [ // children before parents, following the foreign keys
    'delete from guest_request where venue_id = $1', // guest orders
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
