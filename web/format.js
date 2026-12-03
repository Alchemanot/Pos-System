// Pure helpers shared by the screens: HTML escaping, money, times, retry keys. No DOM here, so Node can test it.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }; // characters HTML treats specially

// Mark a string as already-safe HTML.
export const raw = (s) => ({ raw: s }); // wrapped so show() does not escape it again

// Turn any template value into safe HTML text.
function show(v) { // v: string, number, array, raw() or empty
  if (v == null || v === false) return ''; // nothing to show
  if (Array.isArray(v)) return v.map(show).join(''); // lists of fragments
  if (v.raw !== undefined) return v.raw; // trusted fragment from html``
  return String(v).replace(/[&<>"']/g, (c) => ESC[c]); // menu names and errors are escaped
}

// Tagged template: html`<b>${name}</b>` escapes name, keeps the markup.
export function html(strings, ...values) { // strings: the literal parts
  return raw(strings.reduce((out, s, i) => out + s + (i < values.length ? show(values[i]) : ''), '')); // join parts and escaped values
}

// Minor units -> "1.810" or "12,50": Macedonian grouping by hand, because some browsers lack mk locale data and print "1,810".
export function amount(minor) { // no currency, for tight columns
  const v = Math.abs(minor ?? 0); // sign handled separately
  const whole = String(Math.floor(v / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); // dot every three digits
  const cents = v % 100; // denar fraction, rare
  return `${minor < 0 ? '−' : ''}${whole}${cents ? `,${String(cents).padStart(2, '0')}` : ''}`; // comma before decimals
}

// Minor units -> "1.810 ден".
export const money = (minor) => `${amount(minor)} ден`; // 100 minor = 1 MKD

// Whole minutes since a timestamp, as "9 min" or "1 h 04".
export function since(iso, now = Date.now()) { // iso: server time
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000)); // elapsed minutes, never negative
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`; // short form
}

// "20:42" in the device's time zone.
export const clock = (d = new Date()) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); // 24-hour

// Random UUID v4. crypto.randomUUID needs HTTPS, but tablets reach the hub over plain HTTP on the LAN.
export function uuid() { // payment retry key
  const b = crypto.getRandomValues(new Uint8Array(16)); // 16 random bytes, available without HTTPS
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); // hex
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; // 8-4-4-4-12
}

// One payer's share in minor units, rounded up to a whole denar so the last payer pays the remainder.
export function share(dueMinor, payers) { // payers: 1 or more
  if (payers <= 1) return dueMinor; // one payer pays everything
  return Math.min(dueMinor, Math.ceil(dueMinor / payers / 100) * 100); // whole denars, never more than due
}

// Initials for the staff tiles: "Сања Т." -> "СТ".
export const initials = (name) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase(); // first letters
