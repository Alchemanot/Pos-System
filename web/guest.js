// Guest menu behind the table QR codes: read-only, no sign-in, live sold-out flags.
import { html, money } from './format.js'; // escaping and "250 ден", shared with the staff screens

const root = document.getElementById('guest'); // render target
let drawn = ''; // markup on screen

// One menu item: name and price, then allergens, extras and sold-out state in words.
function dish(i) { // i: menu item
  const extras = i.modifiers.map((m) => `${m.name}${m.price_delta_minor ? ` +${money(m.price_delta_minor)}` : ''}`).join(', '); // optional extras
  return html`<li class="dish${i.sold_out ? ' sold' : ''}">${[ // row
    html`<b>${i.name}${i.sold_out && html`<span class="tag">Sold out today</span>`}</b>`, // name; the label carries the state, not only the dimming
    html`<span class="price">${money(i.price_minor)}</span>`, // price, VAT included
    html`<small>${i.allergens ? `Contains: ${i.allergens}` : 'Allergens: please ask your waiter'}</small>`, // null means unknown, never "none"
    extras && html`<small>Can add: ${extras}</small>`, // extras with their price
  ]}</li>`; // end of row
}

// Draw the whole menu.
function render({ venue, menu }) { // from GET /guest/menu
  document.title = `${venue}: menu`; // tab and bookmark name
  const tabs = menu.filter((c) => c.items.length); // empty categories are left out
  const markup = html`${[ // page
    html`<header class="guest-head"><h1>${venue}</h1><p>Menu. Prices include VAT.</p></header>`, // venue
    html`<nav class="guest-nav" aria-label="Menu sections">${tabs.map((c) => html`<a href="#c${c.id}">${c.name}</a>`)}</nav>`, // jump links, sticky
    tabs.map((c) => html`<section class="guest-section" id="c${c.id}" aria-labelledby="h${c.id}"><h2 id="h${c.id}">${c.name}</h2><ul class="dishes">${c.items.map(dish)}</ul></section>`), // one section per category
    !tabs.length && html`<p class="empty">The menu is empty right now. Please ask your waiter.</p>`, // nothing on the menu
    html`<footer class="guest-foot"><p><b>Allergies or intolerances?</b> Tell your waiter before you order.</p><p>To order or pay, please call your waiter.</p></footer>`, // how to order
  ]}`.raw; // end of page
  if (markup !== drawn) root.innerHTML = drawn = markup; // redraw only on change, so the scroll position stays
  root.removeAttribute('aria-busy'); // loaded
}

// Fetch the menu; on failure keep what is shown, or explain.
async function load() { // first load and every minute
  try { // the hub may be unreachable
    const res = await fetch('/guest/menu'); // public endpoint, this hub's venue only
    if (!res.ok) throw new Error(res.status); // e.g. hub without VENUE_ID
    render(await res.json()); // draw it
  } catch { // offline or refused
    if (!drawn) root.innerHTML = drawn = html`<p class="empty">The menu cannot be loaded right now. Please ask your waiter.</p>`.raw; // keep an older menu if there is one
    root.removeAttribute('aria-busy'); // done trying
  } // end of try
}

load(); // first draw
setInterval(load, 60000); // sold-out items update while the guest reads
