// Guest menu behind the table QR codes. Browse without a code; with a table's code, build a basket and send it to the waiter.
// Nothing is billed or cooked until a waiter accepts the order on the staff screen.
import { html, raw, money } from './format.js'; // escaping and "250 ден", shared with the staff screens

const token = new URLSearchParams(location.search).get('t'); // the table's secret from the QR code, if any
const SAVED = `pos.guest.${token}`; // this table's sent orders survive a reload of the page
const g = { // page state
  data: null, // { venue, table, ordering, menu }
  basket: new Map(), // menu item id -> quantity
  sheet: false, // basket review open
  sending: false, // a send is in flight: no double send
  error: '', // why the last send failed
  sent: JSON.parse(sessionStorage.getItem(SAVED) ?? '[]'), // [{ key, status, items }], newest first
}; // end of state
const root = document.getElementById('guest'); // render target
let drawn = ''; // markup on screen

// All menu items by id, for names and prices in the basket.
const itemsById = () => new Map((g.data?.menu ?? []).flatMap((c) => c.items).map((i) => [i.id, i])); // id -> item

// "1 item", "3 items".
const count = (n) => `${n} item${n === 1 ? '' : 's'}`; // English plural

// Add or remove one of an item; zero takes it out of the basket.
function change(id, delta) { // id: menu item id
  const qty = Math.min(20, (g.basket.get(id) ?? 0) + delta); // the API's limit per line
  if (qty > 0) g.basket.set(id, qty); else g.basket.delete(id); // update
  if (!g.basket.size) g.sheet = false; // empty basket: nothing to review
  g.error = ''; // a new attempt
  render(); // redraw
}

// Quantity control for one item: "Add", or − n + once it is in the basket.
function control(i) { // i: menu item
  const qty = g.basket.get(i.id) ?? 0; // how many in the basket
  if (!qty) return html`<button class="add" data-act="inc" data-id="${i.id}" aria-label="Add ${i.name}">Add</button>`; // not chosen yet
  return html`<span class="qty-ctl" role="group" aria-label="${i.name} in your order">${[ // stepper
    html`<button data-act="dec" data-id="${i.id}" aria-label="One ${i.name} fewer">−</button>`, // fewer
    html`<b aria-live="polite">${qty}</b>`, // how many
    html`<button data-act="inc" data-id="${i.id}" aria-label="One ${i.name} more">+</button>`, // more
  ]}</span>`; // end
}

// One menu item: name and price, then allergens, extras and sold-out state in words.
function dish(i, ordering) { // i: menu item; ordering: this guest can order
  const extras = i.modifiers.map((m) => `${m.name}${m.price_delta_minor ? ` +${money(m.price_delta_minor)}` : ''}`).join(', '); // optional extras
  return html`<li class="dish${i.sold_out ? ' sold' : ''}">${[ // row
    html`<b>${i.name}${i.sold_out && html`<span class="tag">Sold out today</span>`}</b>`, // name; the label carries the state, not only the dimming
    html`<span class="price">${money(i.price_minor)}</span>`, // price, VAT included
    html`<small>${i.allergens ? `Contains: ${i.allergens}` : 'Allergens: please ask your waiter'}</small>`, // null means unknown, never "none"
    extras && html`<small>${ordering ? `Extras (${extras}): ask your waiter` : `Can add: ${extras}`}</small>`, // extras are ordered through the waiter
    ordering && !i.sold_out && html`<div class="order-ctl">${control(i)}</div>`, // add to the basket
  ]}</li>`; // end of row
}

// One sent order and what happened to it.
function sentCard(r) { // r: { key, status, items }
  const text = { // what the guest needs to know
    pending: ['Sent to your waiter', 'Waiting for your waiter to confirm. Nothing is prepared before that.'], // not decided yet
    accepted: ['Confirmed', 'Your waiter confirmed it. The kitchen and bar are preparing it.'], // on its way
    declined: ['Not confirmed', 'Your waiter will come to your table to take this order.'], // the waiter comes over
  }[r.status] ?? ['Sent', '']; // unknown state
  return html`<div class="gstatus ${r.status}" role="status"><b>${text[0]}</b><span>${r.items.map((x) => `${x.quantity}× ${x.name}`).join(', ')}</span><small>${text[1]}</small></div>`; // card
}

// The basket review: change quantities, then send.
function sheet() { // g.sheet is set
  const byId = itemsById(); // names and prices
  const lines = [...g.basket].map(([id, qty]) => ({ item: byId.get(id), qty })).filter((l) => l.item); // items still on the menu
  const total = lines.reduce((a, l) => a + l.item.price_minor * l.qty, 0); // sum
  return html`<div class="scrim" data-act="close"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="bt">${[ // dialog
    html`<h2 id="bt">Your order for table ${g.data.table.label}</h2>`, // title
    html`<ul class="basket">${lines.map((l) => html`<li><span>${l.item.name}<small>${money(l.item.price_minor * l.qty)}</small></span>${control(l.item)}</li>`)}</ul>`, // lines with steppers
    html`<div class="sum"><span>Total, VAT included</span><strong>${money(total)}</strong></div>`, // total
    html`<p class="muted">Your waiter confirms the order before it goes to the kitchen and bar. You pay your waiter as usual.</p>`, // how it works
    html`<p class="error" role="alert">${g.error}</p>`, // why a send failed
    html`<div class="actions"><button data-act="close">Keep browsing</button><button class="primary" data-act="send"${raw(g.sending ? ' disabled' : '')}>${g.sending ? 'Sending…' : 'Send to your waiter'}</button></div>`, // go
  ]}</div></div>`; // end of dialog
}

// Draw the whole page; keeps keyboard focus on the same control across redraws.
function render() { // cheap: the page is small
  const d = g.data; // loaded menu
  if (!d) return; // still loading
  const ordering = d.ordering; // valid table and an open day
  const tabs = d.menu.filter((c) => c.items.length); // empty categories are left out
  const byId = itemsById(); // for the basket bar
  const qty = [...g.basket.values()].reduce((a, n) => a + n, 0); // items in the basket
  const total = [...g.basket].reduce((a, [id, n]) => a + (byId.get(id)?.price_minor ?? 0) * n, 0); // basket total
  document.title = `${d.venue}: menu`; // tab and bookmark name
  const markup = html`${[ // page
    html`<header class="guest-head"><h1>${d.venue}</h1><p>${d.table ? `Table ${d.table.label}. ` : ''}Prices include VAT.</p></header>`, // venue and table
    token && !d.table && html`<p class="notice">This QR code is not linked to a table any more. You can look at the menu; please order with your waiter.</p>`, // old or wrong code
    d.table && !ordering && html`<p class="notice">Ordering from your phone is closed right now. Please ask your waiter.</p>`, // no business day open
    g.sent.length > 0 && html`<section class="gsent" aria-label="Your orders">${g.sent.map(sentCard)}</section>`, // what happened to sent orders
    html`<nav class="guest-nav" aria-label="Menu sections">${tabs.map((c) => html`<a href="#c${c.id}">${c.name}</a>`)}</nav>`, // jump links, sticky
    tabs.map((c) => html`<section class="guest-section" id="c${c.id}" aria-labelledby="h${c.id}"><h2 id="h${c.id}">${c.name}</h2><ul class="dishes">${c.items.map((i) => dish(i, ordering))}</ul></section>`), // one section per category
    !tabs.length && html`<p class="empty">The menu is empty right now. Please ask your waiter.</p>`, // nothing on the menu
    html`<footer class="guest-foot"><p><b>Allergies or intolerances?</b> Tell your waiter before you order.</p><p>${ordering ? 'Your waiter confirms every order from this page. You pay your waiter.' : 'To order or pay, please call your waiter.'}</p></footer>`, // how to order
    qty > 0 && !g.sheet && html`<div class="basket-bar"><span><b>${count(qty)}</b> ${money(total)}</span><button class="accent" data-act="review">Review and send</button></div>`, // basket, always in reach
    g.sheet && sheet(), // review dialog
  ]}`.raw; // end of page
  if (markup === drawn) return; // nothing changed: keep the scroll and focus as they are
  const f = document.activeElement?.dataset ?? {}; // the focused control, to put focus back
  root.innerHTML = drawn = markup; // redraw
  root.classList.toggle('has-basket', qty > 0); // room under the footer for the bar
  root.removeAttribute('aria-busy'); // loaded
  const back = f.act && root.querySelector(`[data-act="${f.act}"]${f.id ? `[data-id="${f.id}"]` : ''}`); // same control after the redraw
  (back ?? (g.sheet ? root.querySelector('.modal button.primary') : null))?.focus({ preventScroll: true }); // keyboard users keep their place; nothing focused before, nothing focused after
}

// Fetch the menu; on failure keep what is shown, or explain.
async function load() { // first load and every minute
  try { // the hub may be unreachable
    const res = await fetch(`/guest/menu${token ? `?t=${encodeURIComponent(token)}` : ''}`); // public endpoint, this hub's venue only
    if (!res.ok) throw new Error(res.status); // e.g. hub without VENUE_ID
    g.data = await res.json(); // menu, table, ordering
    for (const id of g.basket.keys()) if (!itemsById().get(id) || itemsById().get(id).sold_out) g.basket.delete(id); // sold out meanwhile: out of the basket
    render(); // draw it
  } catch { // offline or refused
    if (!drawn) root.innerHTML = drawn = html`<p class="empty">The menu cannot be loaded right now. Please ask your waiter.</p>`.raw; // keep an older menu if there is one
    root.removeAttribute('aria-busy'); // done trying
  } // end of try
}

// Ask what happened to orders still waiting.
async function follow() { // every few seconds
  let changed = false; // redraw only if something moved
  for (const r of g.sent.filter((x) => x.status === 'pending')) { // undecided only
    const res = await fetch(`/guest/requests/${r.key}`).catch(() => null); // offline: try next time
    if (!res?.ok) continue; // not now
    const now = await res.json(); // { status, items }
    if (now.status !== r.status) { Object.assign(r, { status: now.status, items: now.items }); changed = true; } // decided
  } // end of loop
  if (changed) { sessionStorage.setItem(SAVED, JSON.stringify(g.sent)); render(); } // keep and show it
}

// Send the basket to the waiter.
async function send() { // from the review dialog
  if (g.sending) return; // a double tap sends nothing more
  Object.assign(g, { sending: true, error: '' }); // busy
  render(); // show "Sending…"
  try { // the hub decides
    const items = [...g.basket].map(([menu_item_id, quantity]) => ({ menu_item_id, quantity })); // what to order
    const res = await fetch('/guest/requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: token, items }) }); // send
    const out = await res.json().catch(() => ({})); // answer
    if (!res.ok) throw new Error(out.error ?? 'Your order could not be sent. Please ask your waiter.'); // sold out, closed, too many waiting
    const byId = itemsById(); // names for the status card
    g.sent.unshift({ key: out.key, status: out.status, items: items.map((i) => ({ name: byId.get(i.menu_item_id).name, quantity: i.quantity })) }); // newest first
    sessionStorage.setItem(SAVED, JSON.stringify(g.sent)); // survives a reload
    Object.assign(g, { basket: new Map(), sheet: false }); // done
    scrollTo({ top: 0 }); // show the status card
  } catch (e) { // refused or offline
    g.error = e.message === 'Failed to fetch' ? 'No connection. Check your internet and try again.' : e.message; // near the button
  } finally { // in every case
    g.sending = false; // accept taps again
    render(); // redraw
  } // end of try
}

const ACT = { // handler per data-act
  inc: (d) => change(Number(d.id), 1), // one more
  dec: (d) => change(Number(d.id), -1), // one fewer
  review: () => { g.sheet = true; g.error = ''; render(); }, // open the basket
  close: () => { g.sheet = false; render(); }, // back to the menu
  send, // send it
}; // end of handlers

document.addEventListener('click', (e) => { // one handler for every control
  const el = e.target.closest('[data-act]'); // the clicked control
  if (!el || el.disabled) return; // not ours, or disabled
  if (el.classList.contains('scrim') && e.target !== el) return; // a tap inside the dialog is not a tap on the backdrop
  ACT[el.dataset.act]?.(el.dataset); // run it
}); // end of handler
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && g.sheet) ACT.close(); }); // Escape closes the basket

load(); // first draw
setInterval(load, 60000); // sold-out items update while the guest reads
setInterval(follow, 5000); // the waiter's answer shows within seconds
