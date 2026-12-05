// Staff screens for the POS: PIN sign-in, tables and ordering, payment, kitchen and bar displays, business day.
// One state object, one render() that redraws #app, and one click handler that dispatches on data-act.
import { html, raw, money, amount, since, clock, uuid, share, initials } from './format.js'; // pure helpers

const MANAGERS = ['supervisor', 'manager', 'owner']; // roles that approve voids and close the day (same list as the API)
const ROLE = { cashier: 'Cashier', waiter: 'Waiter', kitchen: 'Kitchen', bar: 'Bar', supervisor: 'Supervisor', manager: 'Manager', owner: 'Owner' }; // role labels
const START = { kitchen: 'kitchen', bar: 'bar', manager: 'report', owner: 'report' }; // kitchen and bar staff land on their display, managers on the report; everyone else on tables
const TABS = [['tables', 'Tables'], ['kitchen', 'Kitchen'], ['bar', 'Bar'], ['day', 'Day'], ['report', 'Report']]; // header tabs; Report only for managers
const STATUS = { new: 'Not sent', sent: 'Sent', preparing: 'Preparing', ready: 'Ready', served: 'Served', voided: 'Voided' }; // line status labels
const NEXT = { sent: 'preparing', preparing: 'ready', ready: 'preparing' }; // kitchen tap: move on; tapping a ready dish takes it back
const REASONS = ['Wrong item', 'Guest changed mind', 'Quality complaint', 'Kitchen mistake']; // void reason codes
// shortcut: fixed thresholds for the kitchen colours; make them per-item prep times when the menu carries them.
const LATE_MIN = 20, SOON_MIN = 12; // minutes after sending: red late, amber due soon
const PLAIN = { // database rule -> message staff understand
  business_day_venue_id_business_date_key: 'That business date was already opened once. Choose the next date.', // a closed day cannot reopen
  business_day_one_open: 'A business day is already open.', // two open days
  orders_one_open_per_table: 'This table already has an open bill.', // two waiters, one table
}; // end of messages

const s = { // all screen state
  token: sessionStorage.getItem('pos.token'), // sign-in token; per tab, gone when the tab closes
  me: JSON.parse(sessionStorage.getItem('pos.me') ?? 'null'), // signed-in staff member
  view: 'login', // current screen
  roster: [], pick: null, pin: '', loginError: '', // PIN screen
  online: true, // last request reached the hub
  tables: [], area: null, menu: [], cat: 'all', tableId: null, order: null, // tables and ordering
  guestReqs: [], // guest orders from the table QR codes, waiting for a waiter
  pay: null, // payment in progress: { payers, method, received, key }
  kitchen: [], // kitchen or bar queue
  day: null, receipts: [], dayLeft: null, // business day screen
  report: null, // manager report
  modal: null, // open dialog, if any
  busy: false, // a command is in flight: further taps are ignored (no double send or charge)
}; // end of state
if (s.me) s.view = START[s.me.role] ?? 'tables'; // a refreshed tab keeps its session

const root = document.getElementById('app'); // render target
let drawn = ''; // markup currently on screen

// ---------- talking to the hub ----------

// Call the API; throws Error with status and details on refusal.
async function api(method, path, body) { // body: object or undefined
  const headers = s.token ? { authorization: `Bearer ${s.token}` } : {}; // signed-in calls carry the token
  if (body) headers['content-type'] = 'application/json'; // Fastify refuses an empty JSON body, so only when there is one
  let res; // the response
  try { // network errors land in catch
    res = await fetch(path, { method, headers, body: body && JSON.stringify(body) }); // same origin as the page
  } catch { // hub unreachable
    s.online = false; // shows in the header
    throw Object.assign(new Error('The hub cannot be reached. Check the network and try again.'), { status: 0 }); // status 0 = network
  } // end of try
  s.online = true; // the hub answered
  const data = await res.json().catch(() => ({})); // every API answer is JSON
  if (res.ok) return data; // success
  if (res.status === 401 && data.error === 'sign in with your PIN') signOut('Your session ended. Sign in again.'); // token expired; a wrong manager PIN is also 401 but with another message
  const alt = data.details?.alternatives?.map((a) => a.name).join(', '); // sold-out item: what to offer instead
  const text = PLAIN[data.constraint] ?? (alt ? `${data.error}. Try: ${alt}` : data.error ?? `Error ${res.status}`); // database rules in plain words
  throw Object.assign(new Error(text), { status: res.status, details: data.details }); // refusal
}

// Run a command once: ignore taps while one is running, show errors as a message.
async function act(fn) { // fn: async work
  if (s.busy) return; // a double tap does nothing
  s.busy = true; // block further taps
  render(); // show the busy state
  try { // run it
    await fn(); // the work
  } catch (e) { // refused or offline
    if (!e.silent) toast(e.message, 'error'); // cancelled dialogs stay quiet
  } finally { // always
    s.busy = false; // accept taps again
    render(); // redraw with the result
  } // end of try
}

// Reload what the current screen shows. quiet: background refresh, no error message.
async function load(quiet = false) { // called after sign-in, on tab change and every few seconds
  if (!s.token || !s.roster.length) s.roster = await api('GET', '/staff').catch(() => s.roster); // PIN screen, and the managers who can approve
  if (!s.token) { render(); return; } // PIN screen needs only the roster
  try { // fetch per screen
    if (s.view === 'tables') { // tables and ordering
      const [tables, day, menu, guestReqs] = await Promise.all([api('GET', '/tables'), api('GET', '/days/current'), api('GET', '/menu'), api('GET', '/guest-requests')]); // in parallel
      Object.assign(s, { tables, day: day.day, menu, guestReqs }); // store; menu refreshes so sold-out items show at once
      if (s.order) await refreshOrder(); // lines move as the kitchen works
    } else if (s.view === 'day') { // business day
      const [day, receipts] = await Promise.all([api('GET', '/days/current'), api('GET', '/receipts/pending')]); // in parallel
      Object.assign(s, { day: day.day, receipts }); // store
    } else if (s.view === 'report') { // manager report
      s.report = await api('GET', '/reports/day'); // the day's numbers
    } else { // kitchen or bar display
      s.kitchen = await api('GET', `/kitchen?station=${s.view}`); // the station's queue
    } // end of screens
  } catch (e) { // offline or refused
    if (!quiet) toast(e.message, 'error'); // background refresh stays silent; the header shows offline
  } // end of try
  render(); // redraw
}

// Re-read the open order; drop it once it is paid elsewhere.
async function refreshOrder() { // s.order must be set
  s.order = await api('GET', `/orders/${s.order.id}`); // full order with totals
  if (s.order.status !== 'open') { s.order = null; s.pay = null; } // paid or cancelled on another device
}

// ---------- small UI pieces ----------

let toastTimer; // hides the message
// Show a short message under the screen; screen readers announce it.
function toast(text, kind = 'ok') { // kind: ok or error
  const el = document.getElementById('toast'); // message element
  el.textContent = text; // the message
  el.className = `show ${kind}`; // visible, coloured by kind
  clearTimeout(toastTimer); // restart the timer
  toastTimer = setTimeout(() => { el.className = ''; }, kind === 'error' ? 7000 : 3500); // errors stay longer
}

// Number pad. name: which action handles the keys.
const keypad = (name) => html`<div class="keypad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'].map((k) => html`<button data-act="${name}" data-key="${k}"${raw(k.length > 1 ? ` aria-label="${k === 'back' ? 'Delete last digit' : 'Clear'}"` : '')}>${k === 'clear' ? 'Clear' : k === 'back' ? 'Back' : k}</button>`)}</div>`; // 3 x 4 grid

// Apply a keypad key to a digit string.
const typed = (value, key, max) => key === 'clear' ? '' : key === 'back' ? value.slice(0, -1) : (value + key).slice(0, max); // max digits

// PIN dots: filled for each digit entered.
const dots = (pin) => html`<div class="dots" role="img" aria-label="${pin.length} of 4 digits entered">${[0, 1, 2, 3].map((i) => html`<span class="${i < pin.length ? 'on' : ''}"></span>`)}</div>`; // four circles

// aria-pressed attribute for toggle buttons.
const pressed = (on) => raw(` aria-pressed="${on}"`); // true or false

// ---------- screens ----------

// Redraw everything from state.
function render() { // cheap: the screens are small
  document.body.classList.toggle('busy', s.busy); // wait cursor while a command runs
  const screen = s.token ? html`${header()}${!s.online && offline()}${VIEWS[s.view]()}` : loginView(); // signed in or PIN screen
  const markup = html`${screen}${s.modal && modalView()}`.raw; // the new screen
  if (markup !== drawn) root.innerHTML = drawn = markup; // only redraw on change, so a tap during a background refresh is never lost
  if (s.modal && !s.modal.shown) { s.modal.shown = true; root.querySelector('.modal [autofocus], .modal button')?.focus(); } // focus a new dialog once
}

// Top bar with screen tabs, hub status, clock and switch user.
function header() { // signed-in only
  return html`<header class="top">${[ // dark bar
    html`<nav class="tabs" aria-label="Screens">${TABS.filter(([v]) => v !== 'report' || MANAGERS.includes(s.me.role)).map(([v, label]) => html`<button data-act="go" data-view="${v}"${raw(s.view === v ? ' aria-current="page"' : '')}>${label}</button>`)}</nav>`, // tabs
    html`<span class="net ${s.online ? 'ok' : 'down'}">${s.online ? 'Hub connected' : 'Hub unreachable'}</span>`, // status dot and text
    html`<span class="clock">${clock()}</span>`, // time
    html`<button class="who" data-act="signout"><b>${s.me.name}</b> Switch user</button>`, // sign out
  ]}</header>`; // end of bar
}

// Persistent banner while the hub cannot be reached.
// shortcut: no on-device journal yet, so commands made while offline fail instead of queueing; add one before real service.
const offline = () => html`<div class="banner" role="alert">The hub cannot be reached. Nothing new is saved until it is back; the screen retries every few seconds.</div>`; // banner

// PIN screen: pick your name, type your PIN.
function loginView() { // signed-out
  const p = s.roster.find((x) => x.id === s.pick); // chosen person
  return html`<main class="login">${[ // two panels
    html`<section class="roster">${[ // left: who is working
      html`<div class="roster-head"><div><p>Staff sign-in</p><h1>Who is working?</h1></div><span class="clock big">${clock()}</span></div>`, // title and time
      html`<div class="people">${s.roster.map((x) => html`<button class="person" data-act="pick" data-id="${x.id}"${pressed(x.id === s.pick)}><span class="avatar" aria-hidden="true">${initials(x.name)}</span><span><b>${x.name}</b><small>${ROLE[x.role]}</small></span></button>`)}</div>`, // staff tiles
      !s.roster.length && html`<p class="muted">No staff found. Is the hub running and seeded?</p>`, // empty roster
    ]}</section>`, // end of left
    html`<section class="pinpanel">${p ? [ // right: PIN pad for the chosen person
      html`<h2>${p.name}</h2><p class="muted">${ROLE[p.role]}</p>`, // who
      dots(s.pin), // progress
      keypad('pin'), // digits
      html`<p class="error" role="alert">${s.loginError}</p>`, // wrong PIN, lockout
    ] : html`<p class="muted big-hint">Tap your name, then enter your 4-digit PIN.</p>`}${html`<p class="fine">Every sale, change, void and refund is recorded under your own name. Never share a PIN.</p>`}</section>`, // end of right
  ]}</main>`; // end of screen
}

// Tables, ordering and payment in three columns (one at a time on a phone).
function tablesView() { // till and waiter screen
  const areas = [...new Set(s.tables.map((t) => t.area))]; // dining areas
  const area = areas.includes(s.area) ? s.area : areas[0]; // chosen area, first by default
  const table = s.tables.find((t) => t.id === s.tableId); // chosen table
  return html`<main class="till${table ? ' picked' : ''}">${[ // columns
    html`<aside class="bills" aria-label="Tables">${[ // left: table map
      !s.day && html`<div class="warn">No business day is open, so nothing can be sold. <button data-act="go" data-view="day">Open the day</button></div>`, // day closed
      s.guestReqs.length > 0 && guestQueue(), // guest orders waiting for a waiter
      areas.length > 1 && html`<div class="seg" role="group" aria-label="Dining area">${areas.map((a) => html`<button data-act="area" data-area="${a}"${pressed(a === area)}>${a}</button>`)}</div>`, // area switch
      html`<div class="tables">${s.tables.filter((t) => t.area === area).map((t) => { const ask = s.guestReqs.some((r) => r.table_id === t.id); return html`<button class="tile ${t.order_id ? 'open' : 'free'}${ask ? ' ask' : ''}" data-act="table" data-id="${t.id}" aria-label="Table ${t.label}, ${t.order_id ? 'open bill' : 'free'}${ask ? ', guest order waiting' : ''}"${pressed(t.id === s.tableId)}><b>${t.label}</b><small>${ask ? 'Guest order' : t.order_id ? 'Open' : 'Free'}</small></button>`; })}</div>`, // table tiles; a waiting guest order says so in words
      html`<p class="legend"><span class="key open"></span>Open bill <span class="key free"></span>Free</p>`, // legend
    ]}</aside>`, // end of left
    html`<section class="menu">${s.order ? (s.pay ? payView() : menuView()) : pickView(table)}</section>`, // middle: menu or payment
    html`<section class="ticket">${s.order && ticketView(table)}</section>`, // right: the bill
  ]}</main>`; // end of screen
}

// Guest orders from the table QR codes: nothing is cooked or billed until a waiter accepts.
function guestQueue() { // s.guestReqs is not empty
  return html`<section class="greqs" aria-label="Guest orders">${[ // list
    html`<h2>Guest orders <span class="count">${s.guestReqs.length}</span></h2>`, // title with count
    s.guestReqs.map((r) => html`<article class="greq">${[ // one request
      html`<header><b>Table ${r.table_label}</b><span class="muted">${since(r.created_at)} ago</span></header>`, // where and since when
      html`<ul>${r.items.map((i) => html`<li>${i.quantity}× ${i.name}${i.sold_out && html` <span class="bad">sold out</span>`}</li>`)}</ul>`, // what; a dish sold out since then is flagged
      html`<p class="sum sub"><span>Total</span><b>${money(r.total_minor)}</b></p>`, // at today's prices
      html`<div class="actions"><button class="ghost" data-act="gdecline" data-id="${r.id}" aria-label="Decline table ${r.table_label}'s order">Decline</button><button class="accent" data-act="gaccept" data-id="${r.id}" aria-label="Accept table ${r.table_label}'s order and send it">Accept and send</button></div>`, // decide
    ]}</article>`), // end of request
  ]}</section>`; // end of list
}

// Middle column before an order is open.
function pickView(table) { // table: chosen table or undefined
  if (!table) return html`<p class="empty">Choose a table to see its bill or start an order.</p>`; // nothing chosen
  return html`<div class="empty">${[ // free table
    html`<button class="ghost mobile-only" data-act="back">‹ Tables</button>`, // back on phones
    html`<h2>Table ${table.label} is free</h2>`, // state
    html`<button class="primary" data-act="open" data-id="${table.id}">Open table ${table.label}</button>`, // start an order
  ]}</div>`; // end
}

// Category chips and item buttons.
function menuView() { // order is open
  const items = s.cat === 'all' ? s.menu.flatMap((c) => c.items) : s.menu.find((c) => c.id === s.cat)?.items ?? []; // items of the chosen tab
  return html`${[ // menu column
    html`<div class="chips" role="group" aria-label="Categories">${[{ id: 'all', name: 'All' }, ...s.menu].map((c) => html`<button data-act="cat" data-id="${c.id}"${pressed(c.id === s.cat)}>${c.name}</button>`)}</div>`, // tabs
    html`<div class="items">${items.map((i) => html`<button class="item" data-act="item" data-id="${i.id}"${raw(i.sold_out ? ' disabled' : '')}><b>${i.name}</b><span><span>${money(i.price_minor)}</span><small>${i.sold_out ? 'Sold out' : i.station === 'bar' ? 'Bar' : 'Kitchen'}${i.modifiers.length ? ', options' : ''}</small></span></button>`)}</div>`, // item grid
    html`<p class="hint">Tap an item to add it. It goes to the kitchen or bar only when you send it.</p>`, // how it works
  ]}`; // end
}

// The bill: lines with status, totals, send and pay.
function ticketView(table) { // order is open
  const o = s.order; // the order
  const fresh = o.lines.filter((l) => l.status === 'new').length; // lines not sent yet
  const cancellable = o.lines.every((l) => l.status === 'new' || l.status === 'voided') && o.payments.every((p) => p.status === 'declined'); // same rule as the API: nothing to bill, no money
  return html`${[ // ticket column
    html`<div class="ticket-head"><button class="ghost mobile-only" data-act="back" aria-label="Back to tables">‹</button><b class="big-label">${table?.label ?? '#'}</b><div><h2>${table ? `Table ${table.label}` : `Counter order ${o.id}`}</h2><p class="muted">Open ${since(o.opened_at)}</p></div></div>`, // header
    html`<ul class="lines">${o.lines.map(lineRow)}</ul>`, // lines
    !o.lines.length && html`<p class="empty small">No items yet.</p>`, // empty bill
    html`<div class="ticket-foot">${[ // totals and actions
      html`<div class="sum"><span>Total, VAT included</span><strong>${money(o.total_minor)}</strong></div>`, // total
      o.paid_minor > 0 && html`<div class="sum sub"><span>Paid so far</span><span>${money(o.paid_minor)}</span></div><div class="sum sub"><span>Still to pay</span><b>${money(o.due_minor)}</b></div>`, // part-paid
      html`<div class="actions"><button class="${fresh ? 'accent' : ''}" data-act="send"${raw(fresh ? '' : ' disabled')}>${fresh ? `Send ${fresh} item${fresh > 1 ? 's' : ''}` : 'Nothing to send'}</button><button class="primary" data-act="pay"${raw(o.due_minor > 0 && !s.pay ? '' : ' disabled')}>Take payment</button></div>`, // send and pay
      cancellable && html`<button class="ghost wide" data-act="cancelorder">${fresh ? `Cancel order and drop ${fresh} unsent item${fresh > 1 ? 's' : ''}` : 'Cancel order, free the table'}</button>`, // empty bill: free the table
    ]}</div>`, // end of foot
  ]}`; // end
}

// One bill line with the action its state allows.
function lineRow(l) { // l: order line
  const action = l.status === 'new' ? html`<button class="ghost" data-act="remove" data-id="${l.id}" aria-label="Remove ${l.name}">Remove</button>` // unsent: delete freely
    : l.status === 'ready' ? html`<button class="ghost" data-act="served" data-id="${l.id}">Served</button>` // picked up from the pass
    : l.status !== 'voided' ? html`<button class="ghost" data-act="voidask" data-id="${l.id}">Void</button>` : ''; // sent: void with reason
  return html`<li class="line ${l.status}">${[ // row
    html`<span class="qty">${l.quantity}×</span>`, // quantity
    html`<span class="name">${l.name}${l.modifiers && html`<small>${l.modifiers}</small>`}${l.void_reason && html`<small class="bad">Voided: ${l.void_reason}</small>`}</span>`, // name, extras, void reason
    html`<span class="badge ${l.status}">${STATUS[l.status]}</span>`, // state
    html`<span class="price">${amount(l.unit_price_minor * l.quantity)}</span>`, // line total
    html`<span class="act">${action}</span>`, // action
  ]}</li>`; // end of row
}

// Payment: split into payers, cash with change, or card via the terminal.
function payView() { // s.pay is set
  const o = s.order, p = s.pay; // order and payment state
  const amt = share(o.due_minor, p.payers); // this payer's part
  const received = Number(p.received || 0) * 100; // cash handed over, minor units
  const inFlight = o.payments.filter((x) => x.status === 'pending' || x.status === 'unknown'); // card payments not finished
  const quick = [...new Set([Math.ceil(amt / 100), ...[500, 1000, 2000, 5000].filter((v) => v * 100 > amt)])].slice(0, 4); // exact and common notes, in denars
  const ready = p.method === 'card' || received >= amt; // enough cash, or card
  return html`<div class="pay">${[ // payment column
    html`<div class="pay-head"><h2>How are they paying?</h2><button class="ghost" data-act="paycancel">Back to menu</button></div>`, // title
    inFlight.length ? inFlight.map(cardWait) : [ // finish card payments before anything else
      html`<div class="row"><span>Number of payers</span><div class="stepper"><button data-act="payers" data-d="-1" aria-label="One payer fewer">−</button><b aria-live="polite">${p.payers}</b><button data-act="payers" data-d="1" aria-label="One payer more">+</button></div></div>`, // split
      html`<div class="this"><span>This payment</span><strong>${money(amt)}</strong></div>`, // amount
      html`<div class="seg" role="group" aria-label="Payment method"><button data-act="method" data-m="cash"${pressed(p.method === 'cash')}>Cash</button><button data-act="method" data-m="card"${pressed(p.method === 'card')}>Card terminal</button></div>`, // method
      p.method === 'cash' ? [ // cash: count what was handed over
        html`<div class="row"><span>Received</span><strong>${money(received)}</strong></div>`, // received
        html`<div class="quick">${quick.map((v) => html`<button data-act="quick" data-v="${v}">${amount(v * 100)}</button>`)}</div>`, // one-tap amounts
        keypad('cash'), // digits in denars
        html`<div class="row"><span>Change</span><strong>${money(Math.max(0, received - amt))}</strong></div>`, // change
      ] : html`<p class="hint">The guest pays on the card terminal. Tips are taken on the terminal before it approves.</p>`, // card
      html`<button class="primary wide" data-act="charge"${raw(ready ? '' : ' disabled')}>${p.method === 'cash' ? `Charge ${money(amt)}` : `Send ${money(amt)} to the card terminal`}</button>`, // go
    ], // end of form
  ]}</div>`; // end
}

// A card payment waiting for the terminal, or with an unknown outcome.
// shortcut: these buttons stand in for the bank's terminal driver, which will report the result itself.
function cardWait(x) { // x: payment row
  if (x.status === 'pending') return html`<div class="card-wait">${[ // waiting
    html`<h3>Card payment P${x.id}, ${money(x.amount_minor)}</h3><p class="muted">Reference P${x.id} is on the terminal. Enter what the terminal shows.</p>`, // what
    html`<div class="actions three"><button class="primary" data-act="cardres" data-id="${x.id}" data-r="approved">Approved</button><button data-act="cardres" data-id="${x.id}" data-r="declined">Declined</button><button data-act="cardres" data-id="${x.id}" data-r="unknown">No answer</button></div>`, // outcomes
  ]}</div>`; // end
  return html`<div class="card-wait unknown">${[ // unknown: never charge again blindly
    html`<h3>Card payment P${x.id}: outcome unknown</h3><p>Check the terminal's last transaction or ask the bank before charging again. A manager records what happened.</p>`, // instructions
    html`<div class="actions"><button class="primary" data-act="cardres" data-id="${x.id}" data-r="approved">It was approved</button><button data-act="cardres" data-id="${x.id}" data-r="declined">It was declined</button></div>`, // manager outcomes
  ]}</div>`; // end
}

// Kitchen or bar display: one ticket per order, oldest first.
function kitchenView() { // s.view is kitchen or bar
  const tickets = []; // [{ order_id, table, waiter, first, lines }]
  for (const l of s.kitchen) { // lines arrive oldest first
    let t = tickets.find((x) => x.order_id === l.order_id); // ticket of this order
    if (!t) tickets.push(t = { order_id: l.order_id, table: l.table_label, waiter: l.waiter, first: l.created_at, lines: [] }); // new ticket
    t.lines.push(l); // add the line
  } // end of grouping
  const mins = (t) => (Date.now() - new Date(t.first)) / 60000; // minutes since sent
  const late = tickets.filter((t) => mins(t) >= LATE_MIN).length; // late tickets
  const todo = {}; // dish -> count still to make
  for (const l of s.kitchen) if (l.status !== 'ready') todo[l.name] = (todo[l.name] ?? 0) + l.quantity; // not ready yet
  return html`<main class="kds">${[ // dark display
    html`<div class="kds-head"><h1>${s.view === 'bar' ? 'Bar' : 'Kitchen'}</h1><span><b>${tickets.length}</b> ticket${tickets.length === 1 ? '' : 's'}</span><span><b>${late}</b> late</span></div>`, // counts
    html`<div class="kds-body">${[ // tickets and to-do list
      html`<div class="tickets">${tickets.length ? tickets.map((t) => ticketCard(t, mins(t))) : html`<p class="empty dark">Nothing to make. New orders appear here when a waiter sends them.</p>`}</div>`, // tickets
      html`<aside class="todo"><h2>Still to make</h2><ul>${Object.entries(todo).sort((a, b) => b[1] - a[1]).map(([n, q]) => html`<li><b>${q}</b>${n}</li>`)}</ul><p class="fine">Tap a dish to move it on: sent, preparing, ready. Tap a ready dish to take it back.</p></aside>`, // totals per dish
    ]}</div>`, // end of body
  ]}</main>`; // end
}

// One kitchen ticket.
function ticketCard(t, min) { // t: grouped ticket, min: minutes since sent
  const state = min >= LATE_MIN ? 'late' : min >= SOON_MIN ? 'soon' : 'ontime'; // colour band
  const allReady = t.lines.every((l) => l.status === 'ready'); // nothing left to do
  return html`<article class="kticket ${state}">${[ // card
    html`<header><b class="big-label">${t.table ?? `#${t.order_id}`}</b><span>${t.waiter}<br>sent ${clock(new Date(t.first))}</span><span class="timer"><b>${Math.floor(min)} min</b><small>${state === 'late' ? 'late' : state === 'soon' ? 'due soon' : 'on time'}</small></span></header>`, // header
    html`<ul>${t.lines.map((l) => html`<li><button data-act="advance" data-id="${l.id}" data-s="${l.status}" aria-label="${l.quantity} ${l.name}, ${STATUS[l.status]}. Tap to mark ${STATUS[NEXT[l.status]]}"><b>${l.quantity}</b><span>${l.name}${l.modifiers && html`<small>${l.modifiers}</small>`}</span><span class="badge ${l.status}">${STATUS[l.status]}</span></button></li>`)}</ul>`, // lines
    html`<button class="primary wide" data-act="allready" data-id="${t.order_id}"${raw(allReady ? ' disabled' : '')}>${allReady ? `Ready for ${t.waiter}` : `Mark all ready for ${t.waiter}`}</button>`, // bulk ready
  ]}</article>`; // end
}

// Business day and the fiscal printer queue.
function dayView() { // day screen
  const d = s.day; // open day or null
  const left = s.dayLeft; // what blocked the last close attempt
  return html`<main class="page">${[ // simple page
    html`<section class="panel">${[ // day
      html`<h1>Business day</h1>`, // title
      d ? [ // open
        html`<p>Business date <b>${d.business_date.slice(0, 10)}</b>, open since ${new Date(d.opened_at).toLocaleString('en-GB')}. Orders after midnight still book to this day.</p>`, // which day
        left && html`<div class="warn">The day still has unfinished work: ${left.open_orders} open bills, ${left.open_payments} card payments in progress, ${left.open_receipts} receipts not printed.</div>`, // blockers
        html`<button class="primary" data-act="closeday">Close the day</button>`, // close
      ] : [ // closed
        html`<p>No business day is open. Open one to start selling.</p>`, // state
        html`<label class="field">Business date<input id="bizdate" type="date" value="${new Date().toLocaleDateString('en-CA')}"></label>`, // date, today by default
        html`<button class="primary" data-act="openday">Open the day</button>`, // open
      ], // end of state
    ]}</section>`, // end of day
    html`<section class="panel">${[ // fiscal queue
      html`<h2>Fiscal printer queue</h2>`, // title
      html`<p class="muted">Paid bills wait here until the fiscal printer confirms their receipt number. One receipt per bill, never two.</p>`, // explanation
      s.receipts.length ? html`<ul class="rows">${s.receipts.map((r) => html`<li><span>Receipt ${r.id}, order ${r.order_id}</span><b>${money(r.total_minor)}</b><span class="badge ${r.status}">${r.status === 'unknown' ? 'Ask the printer' : 'Waiting'}</span><button data-act="fiscalask" data-id="${r.id}">Printed…</button>${r.status === 'pending' && html`<button class="ghost" data-act="fiscalunknown" data-id="${r.id}">Printer error</button>`}</li>`)}</ul>` : html`<p class="empty small">Nothing waiting.</p>`, // receipts
    ]}</section>`, // end of queue
  ]}</main>`; // end
}

// "1 bill", "3 bills".
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`; // English plural for counts

// One headline number.
const kpi = (label, value, sub, tone = '') => html`<div class="kpi ${tone}"><span>${label}</span><strong>${value}</strong><small>${sub}</small></div>`; // label, big value, context line

// Manager report: headline numbers, payments, best sellers, staff, open bills, voids, and the guest menu link.
function reportView() { // managers only; the API refuses everyone else
  const r = s.report; // the report, or null while it loads
  if (!r || !r.day) return html`<main class="page"><p class="empty">${r ? 'No business day yet. Open one on the Day tab.' : 'Loading the report…'}</p></main>`; // nothing to show yet
  const t = r.totals, p = r.payments, d = r.day; // parts of the report
  const taken = p.cash_minor + p.card_minor; // money taken
  const pct = (v) => (taken ? Math.round((v * 100) / taken) : 0); // percent of the money taken
  const avg = t.paid_bills ? Math.round(t.sales_minor / t.paid_bills / 100) * 100 : 0; // average bill, whole denars
  const guest = `${location.origin}/guest`; // the address for the table QR codes
  const empty = (text) => html`<p class="empty small">${text}</p>`; // empty list
  return html`<main class="page report">${[ // wide page
    html`<header class="report-head"><h1>Day report</h1><p class="muted">Business date <b>${d.business_date}</b>, ${d.closed_at ? `closed ${new Date(d.closed_at).toLocaleString('en-GB')}` : `open since ${new Date(d.opened_at).toLocaleString('en-GB')}`}. Updates by itself every few seconds.</p></header>`, // which day
    html`<section class="kpis" aria-label="Headline numbers">${[ // four tiles
      kpi('Sales', money(t.sales_minor), `${plural(t.paid_bills, 'paid bill')}, average ${money(avg)}`), // what was sold
      kpi('Open bills', money(t.open_minor), `${plural(t.open_bills, 'bill')} still at the tables`, t.open_bills ? 'open' : ''), // not paid yet
      kpi('Tips', money(p.tips_minor), 'Kept apart from sales'), // tips
      kpi('Voids', money(t.void_minor), `${plural(t.void_count, 'item')} taken back`, t.void_count ? 'warn' : ''), // exceptions
    ]}</section>`, // end of tiles
    html`<div class="report-grid">${[ // panels
      html`<section class="panel"><h2>Payments</h2>${[ // cash vs card
        [['Cash', p.cash_minor], ['Card', p.card_minor]].map(([name, v]) => html`<div class="split"><span>${name}</span><b>${money(v)}</b><span class="bar" aria-hidden="true"><span style="width:${pct(v)}%"></span></span><small>${pct(v)}%</small></div>`), // one row per method, the number always in text
        p.card_in_flight > 0 && html`<div class="warn">${plural(p.card_in_flight, 'card payment')} waiting for the terminal or a manager. Not counted yet.</div>`, // in flight
        t.cancelled_bills > 0 && html`<p class="muted">${plural(t.cancelled_bills, 'bill')} cancelled with nothing to pay.</p>`, // freed tables
      ]}</section>`, // end of payments
      html`<section class="panel"><h2>Best sellers</h2>${r.top_items.length ? html`<table><thead><tr><th scope="col">Item</th><th scope="col" class="num">Sold</th><th scope="col" class="num">Sales</th></tr></thead><tbody>${r.top_items.map((i) => html`<tr><td>${i.name}<small>${i.station === 'bar' ? 'Bar' : 'Kitchen'}</small></td><td class="num">${i.quantity}</td><td class="num">${amount(i.sales_minor)}</td></tr>`)}</tbody></table>` : empty('Nothing sent to the kitchen or bar yet.')}</section>`, // top 10
      html`<section class="panel"><h2>Staff</h2>${r.staff.length ? html`<table><thead><tr><th scope="col">Name</th><th scope="col" class="num">Paid bills</th><th scope="col" class="num">Sales</th><th scope="col" class="num">Open</th></tr></thead><tbody>${r.staff.map((x) => html`<tr><td>${x.name}<small>${ROLE[x.role] ?? x.role}</small></td><td class="num">${x.paid_bills}</td><td class="num">${amount(x.sales_minor)}</td><td class="num">${x.open_bills}</td></tr>`)}</tbody></table>` : empty('No bills opened yet.')}</section>`, // per person
      html`<section class="panel"><h2>Open bills</h2>${r.open_bills.length ? html`<table><thead><tr><th scope="col">Table</th><th scope="col">Waiter</th><th scope="col" class="num">Open for</th><th scope="col" class="num">Total</th><th scope="col" class="num">Paid</th></tr></thead><tbody>${r.open_bills.map((o) => html`<tr><td>${o.table_label ?? `Counter #${o.id}`}</td><td>${o.waiter}</td><td class="num">${since(o.opened_at)}</td><td class="num">${amount(o.total_minor)}</td><td class="num">${amount(o.paid_minor)}</td></tr>`)}</tbody></table>` : empty('No open bills.')}</section>`, // oldest first
      html`<section class="panel"><h2>Voids</h2>${r.voids.length ? html`<ul class="rows voids">${r.voids.map((v) => html`<li><span><b>${v.quantity}× ${v.name}</b><small>${v.void_reason}. Voided by ${v.voided_by}, approved by ${v.approved_by}, ${v.table_label ? `table ${v.table_label}` : `counter order ${v.order_id}`}.</small></span><b class="num">${money(v.amount_minor)}</b></li>`)}</ul>` : empty('No voids today.')}</section>`, // every void with who and why
      html`<section class="panel"><h2>Table QR codes</h2><p>Make a QR code of each table's address and put it on that table. Guests see the live menu and can send an order, which waits on the Tables screen until a waiter accepts it. The secret in each address stops orders for other tables.</p><ul class="rows">${(r.guest_links ?? []).map((l) => html`<li><span>Table ${l.label}<small>${l.area}</small></span><a class="url" href="/guest?t=${l.guest_token}" target="_blank" rel="noopener">${guest}?t=${l.guest_token}</a></li>`)}</ul><p class="muted">Menu only, no ordering: <a href="/guest" target="_blank" rel="noopener">${guest}</a>. With a temporary demo link the address changes on every restart, so print the codes once the hub has its permanent address.</p></section>`, // per-table QR links
    ]}</div>`, // end of panels
  ]}</main>`; // end
}

const VIEWS = { tables: tablesView, kitchen: kitchenView, bar: kitchenView, day: dayView, report: reportView }; // screen per tab

// ---------- dialogs ----------

// The open dialog.
function modalView() { // s.modal is set
  const m = s.modal; // dialog state
  const body = { item: itemModal, void: voidModal, approve: approveModal, fiscal: fiscalModal }[m.kind](m); // content per kind
  return html`<div class="scrim" data-act="dismiss"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="mt">${body}</div></div>`; // overlay; tapping outside cancels
}

// Item with options and quantity.
function itemModal(m) { // m: { item, mods, qty }
  const unit = m.item.price_minor + m.item.modifiers.filter((x) => m.mods.includes(x.id)).reduce((a, x) => a + x.price_delta_minor, 0); // price with extras
  return html`${[ // content
    html`<h2 id="mt">${m.item.name}</h2><p class="muted">Goes to the ${m.item.station}. ${m.item.allergens ? `Allergens: ${m.item.allergens}` : 'Allergens unknown: ask the kitchen.'}</p>`, // what and where
    html`<h3>Add</h3><div class="opts">${m.item.modifiers.map((x) => html`<button data-act="mod" data-id="${x.id}"${pressed(m.mods.includes(x.id))}>${x.name}<small>${x.price_delta_minor ? `+${money(x.price_delta_minor)}` : ''}</small></button>`)}</div>`, // options
    html`<div class="row"><span>Quantity</span><div class="stepper"><button data-act="qty" data-d="-1" aria-label="One fewer">−</button><b aria-live="polite">${m.qty}</b><button data-act="qty" data-d="1" aria-label="One more">+</button></div></div>`, // quantity
    html`<div class="actions"><button data-act="dismiss">Cancel</button><button class="primary" data-act="additem" autofocus>Add ${m.qty}, ${money(unit * m.qty)}</button></div>`, // confirm
  ]}`; // end
}

// Reason for a void.
function voidModal(m) { // m: { line }
  return html`${[ // content
    html`<h2 id="mt">Void ${m.line.quantity}× ${m.line.name}</h2><p class="muted">Choose a reason. It is recorded with your name and the approving manager.</p>`, // what
    html`<div class="opts">${REASONS.map((r) => html`<button data-act="void" data-r="${r}">${r}</button>`)}</div>`, // reasons
    html`<div class="actions"><button data-act="dismiss" autofocus>Cancel</button></div>`, // cancel
  ]}`; // end
}

// Manager approval with the manager's own PIN on this device.
function approveModal(m) { // m: { title, pick, pin, error }
  const managers = s.roster.filter((x) => MANAGERS.includes(x.role) && x.venue_id === s.me.venue_id && x.id !== s.me.id); // who may approve here
  return html`${[ // content
    html`<h2 id="mt">${m.title}</h2><p class="muted">A supervisor or manager approves with their own PIN.</p>`, // why
    html`<div class="opts">${managers.map((x) => html`<button data-act="approver" data-id="${x.id}"${pressed(x.id === m.pick)}>${x.name}<small>${ROLE[x.role]}</small></button>`)}</div>`, // approvers
    m.pick && [dots(m.pin), keypad('apin')], // their PIN
    html`<p class="error" role="alert">${m.error ?? ''}</p>`, // wrong PIN
    html`<div class="actions"><button data-act="dismiss">Cancel</button></div>`, // cancel
  ]}`; // end
}

// Fiscal number from the printer.
function fiscalModal(m) { // m: { id }
  return html`${[ // content
    html`<h2 id="mt">Receipt ${m.id} printed</h2><p class="muted">Type the fiscal number printed on the receipt.</p>`, // what
    html`<label class="field">Fiscal number<input id="fiscalno" autocomplete="off" autofocus></label>`, // number
    html`<div class="actions"><button data-act="dismiss">Cancel</button><button class="primary" data-act="fiscalsave">Save</button></div>`, // confirm
  ]}`; // end
}

// Run call() without approval; on "manager approval required" ask for a manager PIN and retry with it.
async function approved(call, title) { // call(approver) -> Promise
  try { return await call(); } catch (e) { if (e.status !== 403) throw e; } // managers act alone; others get 403
  return new Promise((resolve, reject) => { s.modal = { kind: 'approve', title, call, resolve, reject, pick: null, pin: '' }; render(); }); // wait for the dialog
}

// Close the dialog; an approval dialog rejects quietly.
function dismiss() { // Cancel, Escape or tap outside
  s.modal?.reject?.(Object.assign(new Error('cancelled'), { silent: true })); // the waiting command stops without a message
  s.modal = null; // closed
  render(); // redraw
}

// ---------- actions (data-act) ----------

const A = { // handler per data-act; d = the button's data-* values
  // PIN screen
  pick: (d) => { s.pick = Number(d.id); s.pin = ''; s.loginError = ''; render(); }, // choose a person
  pin: (d) => { s.pin = typed(s.pin, d.key, 4); s.loginError = ''; render(); if (s.pin.length === 4) signIn(); }, // fourth digit signs in
  signout: () => signOut(), // switch user

  // navigation
  go: (d) => { s.view = d.view; s.dayLeft = null; render(); load(); }, // change screen
  area: (d) => { s.area = d.area; render(); }, // dining area
  table: (d) => act(async () => { // choose a table
    const t = s.tables.find((x) => x.id === Number(d.id)); // the table
    Object.assign(s, { tableId: t.id, pay: null, order: null }); // reset the bill
    if (t.order_id) s.order = await api('GET', `/orders/${t.order_id}`); // its open bill
  }), // end of handler
  back: () => { Object.assign(s, { tableId: null, order: null, pay: null }); render(); }, // phones: back to the map

  // ordering
  open: (d) => act(async () => { // start an order on a free table
    try { // usually succeeds
      s.order = await api('POST', '/orders', { table_id: Number(d.id) }); // the new order
    } catch (e) { // someone was faster
      if (!e.details?.order_id) throw e; // another refusal, e.g. day closed
      s.order = await api('GET', `/orders/${e.details.order_id}`); // show the live order instead
      toast('Someone opened this table a moment ago. This is their order.'); // explain
    } // end of try
    await load(true); // the tile turns open
  }), // end of handler
  cat: (d) => { s.cat = d.id === 'all' ? 'all' : Number(d.id); render(); }, // category tab
  item: (d) => { // tap a menu item
    const item = s.menu.flatMap((c) => c.items).find((i) => i.id === Number(d.id)); // the item
    if (item.modifiers.length) { s.modal = { kind: 'item', item, mods: [], qty: 1 }; render(); return; } // options first
    addLine(item.id, 1, []); // plain items go straight on the bill
  }, // end of handler
  mod: (d) => { const m = s.modal, id = Number(d.id); m.mods = m.mods.includes(id) ? m.mods.filter((x) => x !== id) : [...m.mods, id]; render(); }, // toggle an option
  qty: (d) => { s.modal.qty = Math.min(99, Math.max(1, s.modal.qty + Number(d.d))); render(); }, // 1..99, the API's range
  additem: () => { const m = s.modal; s.modal = null; addLine(m.item.id, m.qty, m.mods); }, // confirm the item dialog
  send: () => act(async () => { // send new lines to kitchen and bar
    const { sent } = await api('POST', `/orders/${s.order.id}/send`); // only unsent lines move; a double tap sends nothing more
    const k = sent.filter((x) => x.station === 'kitchen').length; // to the kitchen
    toast(`Sent: ${k} to the kitchen, ${sent.length - k} to the bar.`); // confirm
    await refreshOrder(); // statuses change
  }), // end of handler
  cancelorder: () => act(async () => { // close a bill that has nothing to pay
    await api('POST', `/orders/${s.order.id}/cancel`); // refused if anything is billable or paid
    const table = s.tables.find((t) => t.id === s.tableId); // for the message
    toast(table ? `Order cancelled. Table ${table.label} is free.` : 'Order cancelled.'); // confirm
    Object.assign(s, { order: null, pay: null, tableId: null }); // back to the map
    await load(true); // the tile turns free
  }), // end of handler
  remove: (d) => act(async () => { await api('DELETE', `/lines/${d.id}`); await refreshOrder(); }), // unsent line
  served: (d) => act(async () => { await api('PATCH', `/lines/${d.id}`, { status: 'served' }); await refreshOrder(); }), // picked up from the pass
  voidask: (d) => { s.modal = { kind: 'void', line: s.order.lines.find((l) => l.id === Number(d.id)) }; render(); }, // ask for a reason
  void: (d) => { // reason chosen
    const line = s.modal.line; // the line
    s.modal = null; // close the reason dialog
    act(async () => { // void it, with approval if needed
      await approved((approver) => api('POST', `/lines/${line.id}/void`, { reason: d.r, ...(approver && { approver }) }), `Approve voiding ${line.name}`); // the void
      toast(`${line.name} voided.`); // confirm
      await refreshOrder(); // the line shows as voided
    }); // end of command
  }, // end of handler

  // payment
  pay: () => { s.pay = { payers: 1, method: 'cash', received: '', key: uuid() }; render(); }, // start; the key is reused if this charge is retried
  paycancel: () => { s.pay = null; render(); }, // back to the menu
  payers: (d) => { s.pay.payers = Math.min(20, Math.max(1, s.pay.payers + Number(d.d))); render(); }, // 1..20 payers
  method: (d) => { s.pay.method = d.m; render(); }, // cash or card
  quick: (d) => { s.pay.received = d.v; render(); }, // one-tap received amount
  cash: (d) => { s.pay.received = typed(s.pay.received, d.key, 6); render(); }, // up to 999.999 denars
  charge: () => act(async () => { // take this payer's part
    const o = s.order, p = s.pay; // order and payment state
    const amt = share(o.due_minor, p.payers); // this payer's part
    const body = { method: p.method, amount_minor: amt, idempotency_key: p.key }; // the key makes a retry safe
    if (p.method === 'cash') body.tendered_minor = Number(p.received) * 100; // cash handed over, for change
    let out; // the answer
    try { // charge
      out = await api('POST', `/orders/${o.id}/payments`, body); // the tender
    } catch (e) { // refused or offline
      if (e.status) p.key = uuid(); // the hub answered: the next tap is a new attempt. Offline: keep the key so a retry cannot charge twice
      throw e; // show the message
    } // end of try
    p.key = uuid(); // this attempt is done
    p.received = ''; // the next payer starts from zero
    if (p.method === 'cash') toast(`Cash taken. Change: ${money(out.payment.change_minor)}.`); // change to hand back
    afterPayment(out, p.method === 'cash'); // next payer or done
    if (s.order) await refreshOrder(); // a pending card payment shows its buttons
  }), // end of handler
  cardres: (d) => act(async () => { // terminal outcome
    const pay = s.order.payments.find((x) => x.id === Number(d.id)); // the payment
    const run = (approver) => api('PATCH', `/payments/${pay.id}`, { status: d.r, ...(approver && { approver }) }); // report it
    const out = pay.status === 'unknown' ? await approved(run, `Approve: card payment P${pay.id} was ${d.r}`) : await run(); // only an unknown outcome needs a manager
    if (d.r === 'declined') toast('Card declined. Take another payment.', 'error'); // try again
    if (d.r === 'unknown') toast('Outcome unknown. No new card attempt until a manager checks it.', 'error'); // blocked
    afterPayment(out, d.r === 'approved'); // next payer or done
    if (s.order) await refreshOrder(); // update the bill
  }), // end of handler

  // kitchen and bar
  advance: (d) => act(async () => { await api('PATCH', `/lines/${d.id}`, { status: NEXT[d.s] }); await load(true); }), // move a dish on (or back from ready)
  allready: (d) => act(async () => { // every dish of the ticket to ready
    for (const l of s.kitchen.filter((x) => x.order_id === Number(d.id) && x.status !== 'ready')) { // what is left
      if (l.status === 'sent') await api('PATCH', `/lines/${l.id}`, { status: 'preparing' }); // the API moves one step at a time
      await api('PATCH', `/lines/${l.id}`, { status: 'ready' }); // ready at the pass
    } // end of loop
    await load(true); // redraw the queue
  }), // end of handler

  // guest orders
  gaccept: (d) => act(async () => { // onto the table's bill and to the kitchen and bar
    const r = s.guestReqs.find((x) => x.id === Number(d.id)); // the request
    const out = await api('POST', `/guest-requests/${d.id}/accept`); // a sold-out dish refuses the whole order
    toast(`Table ${r.table_label}: ${out.sent} item${out.sent === 1 ? '' : 's'} sent to the kitchen and bar.`); // confirm
    if (s.order?.id === out.order_id) await refreshOrder(); // the bill on screen gets the lines
    await load(true); // queue and tiles update
  }), // end of handler
  gdecline: (d) => act(async () => { // nothing billed; the waiter goes to the table
    const r = s.guestReqs.find((x) => x.id === Number(d.id)); // the request
    await api('POST', `/guest-requests/${d.id}/decline`); // the guest's phone says the waiter is coming
    toast(`Declined. Go to table ${r.table_label} and take the order in person.`); // what to do now
    await load(true); // queue and tiles update
  }), // end of handler

  // business day and fiscal queue
  openday: () => act(async () => { // open a day
    const date = document.getElementById('bizdate').value; // chosen date
    s.day = await api('POST', '/days', { business_date: date }); // opened
    toast(`Business day ${date} is open.`); // confirm
  }), // end of handler
  closeday: () => act(async () => { // close the open day
    try { // refused while work is unfinished
      await approved((approver) => api('POST', '/days/close', approver ? { approver } : {}), 'Approve closing the day'); // manager only
    } catch (e) { // show what is left
      if (e.status === 409 && e.details) s.dayLeft = e.details; // counts of unfinished work
      throw e; // and the message
    } // end of try
    s.dayLeft = null; // nothing left
    toast('Business day closed.'); // confirm
    await load(true); // day now null
  }), // end of handler
  fiscalask: (d) => { s.modal = { kind: 'fiscal', id: Number(d.id) }; render(); }, // ask for the fiscal number
  fiscalsave: () => { // save the fiscal number
    const number = document.getElementById('fiscalno').value.trim(); // typed number
    if (!number) { toast('Type the fiscal number from the receipt.', 'error'); return; } // required
    const id = s.modal.id; // the receipt
    s.modal = null; // close
    act(async () => { await approved((approver) => api('PATCH', `/receipts/${id}`, { status: 'printed', fiscal_number: number, ...(approver && { approver }) }), `Approve fiscal number ${number}`); toast(`Receipt ${id} recorded.`); await load(true); }); // record it; a manager confirms the number
  }, // end of handler
  // shortcut: manual stand-in for the fiscal printer driver, which will report this itself.
  fiscalunknown: (d) => act(async () => { await api('PATCH', `/receipts/${d.id}`, { status: 'unknown' }); await load(true); }), // ask the printer before any reprint

  // manager approval dialog
  approver: (d) => { Object.assign(s.modal, { pick: Number(d.id), pin: '', error: '' }); render(); }, // choose the manager
  apin: (d) => { // manager PIN keys
    const m = s.modal; // dialog state
    m.pin = typed(m.pin, d.key, 4); // the digits
    m.error = ''; // clear the last error
    render(); // show the dots
    if (m.pin.length === 4) m.call({ staff_id: m.pick, pin: m.pin }).then((out) => { s.modal = null; m.resolve(out); }, (e) => { m.pin = ''; m.error = e.message; render(); }); // retry the command with the approval
  }, // end of handler
  dismiss: () => dismiss(), // Cancel or a tap on the scrim; taps inside the dialog are filtered in the click handler
}; // end of handlers

// Add a line to the open order.
function addLine(menu_item_id, quantity, modifier_ids) { // ids from the menu
  act(async () => { await api('POST', `/orders/${s.order.id}/lines`, { menu_item_id, quantity, modifier_ids }); await refreshOrder(); }); // add and redraw
}

// After a payment: close the bill if it is paid, else move to the next payer.
function afterPayment(out, approvedNow) { // out: { payment, receipt }
  if (out.receipt) { // fully paid: one fiscal receipt queued
    toast(`Bill paid. Fiscal receipt ${out.receipt.id} is queued for the printer.`); // confirm
    Object.assign(s, { order: null, pay: null, tableId: null }); // table is free again
    load(true); // tiles update
  } else if (approvedNow && s.pay) s.pay.payers = Math.max(1, s.pay.payers - 1); // one payer done
}

// PIN sign-in.
function signIn() { // s.pick and s.pin are set
  act(async () => { // one attempt at a time
    try { // wrong PIN is common
      const out = await api('POST', '/login', { staff_id: s.pick, pin: s.pin }); // sign in
      Object.assign(s, { token: out.token, me: out.staff, view: START[out.staff.role] ?? 'tables', pick: null }); // signed in
      sessionStorage.setItem('pos.token', out.token); // survives a reload of this tab
      sessionStorage.setItem('pos.me', JSON.stringify(out.staff)); // who
      await load(); // first screen
    } catch (e) { // refused
      s.loginError = e.status === 0 || e.status === 429 ? e.message : 'Wrong PIN. After 5 wrong tries the account locks for 5 minutes.'; // near the keypad
    } finally { // in every case
      s.pin = ''; // never keep a PIN around
    } // end of try
  }); // end of command
}

// Back to the PIN screen.
function signOut(message) { // message: optional reason
  sessionStorage.removeItem('pos.token'); // forget the token
  sessionStorage.removeItem('pos.me'); // and the person
  Object.assign(s, { token: null, me: null, view: 'login', pick: null, pin: '', order: null, pay: null, tableId: null, modal: null }); // clean slate
  if (message) toast(message, 'error'); // why
  load(); // fetch the roster
}

// ---------- wiring ----------

document.addEventListener('click', (e) => { // one handler for every button
  const el = e.target.closest('[data-act]'); // the clicked control
  if (!el || el.disabled) return; // not ours, or disabled
  if (el.dataset.act === 'dismiss' && el !== e.target && !e.target.closest('button[data-act="dismiss"]') && el.classList.contains('scrim')) return; // a tap inside the dialog is not a tap on the scrim
  A[el.dataset.act]?.(el.dataset, e); // run it
}); // end of handler

document.addEventListener('keydown', (e) => { // keyboard: PIN typing and Escape
  if (e.key === 'Escape' && s.modal) { dismiss(); return; } // close a dialog
  if (e.target.matches('input')) return; // typing in a field
  const key = /^[0-9]$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'back' : null; // digits and delete
  if (!key) return; // other keys
  if (s.modal?.kind === 'approve' && s.modal.pick) A.apin({ key }); // manager PIN
  else if (!s.token && s.pick) A.pin({ key }); // own PIN
  else if (s.pay?.method === 'cash' && !s.modal) A.cash({ key }); // cash received
}); // end of handler

setInterval(() => { if (!s.modal && !s.busy && !document.activeElement?.matches('input')) load(true); }, 5000); // live refresh; paused while a dialog or field is in use
setInterval(() => { for (const el of document.querySelectorAll('.clock')) el.textContent = clock(); }, 10000); // keep the clocks right without a redraw
load(); // first draw
