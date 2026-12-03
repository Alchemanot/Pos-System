// Staff screens: the hub serves them without a token, refuses path tricks, and the money/escaping helpers are right.
import { test, after } from 'node:test'; // built-in test runner
import assert from 'node:assert/strict'; // assertions

process.env.POS_SECRET ??= 'test-secret'; // token key; no database is touched here
const { buildApp } = await import('../src/app.js'); // the API
const { pool } = await import('../src/db.js'); // closed at the end so the process exits
const { html, money, share, uuid, since } = await import('../../web/format.js'); // frontend helpers
const app = buildApp(); // app under test
after(async () => { await app.close(); await pool.end(); }); // clean shutdown

test('hub serves the screens without a token', async () => { // static files
  const page = await app.inject({ method: 'GET', url: '/' }); // app shell
  assert.equal(page.statusCode, 200); // served
  assert.match(page.headers['content-type'], /text\/html/); // as HTML
  const js = await app.inject({ method: 'GET', url: '/web/app.js' }); // script
  assert.match(js.headers['content-type'], /javascript/); // as a module script
  assert.equal((await app.inject({ method: 'GET', url: '/web/..%2Fapi%2F.env' })).statusCode, 400); // no path tricks: the secret file stays private
}); // end of test

test('helpers: escaping, money, split, keys, durations', () => { // pure functions
  assert.equal(html`<b>${'<img onerror=x>'}</b>`.raw, '<b>&lt;img onerror=x&gt;</b>'); // menu names cannot inject markup
  assert.equal(money(181000), '1.810 ден'); // minor units, Macedonian grouping
  assert.equal(money(123456789), '1.234.567,89 ден'); // millions and a fraction
  assert.equal(money(-38000), '−380 ден'); // refunds
  assert.equal(money(0), '0 ден'); // nothing paid yet
  assert.equal(share(181000, 3), 60400); // first payer of three pays 604, rounded up to a denar
  assert.equal(share(181000 - 60400 * 2, 1), 60200); // the last payer pays exactly the rest
  assert.equal(share(5000, 3), 1700); // small bills still split
  assert.match(uuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); // valid v4, accepted by the API's uuid format
  assert.equal(since('2026-12-03T10:00:00Z', Date.parse('2026-12-03T11:04:30Z')), '1 h 04'); // long table time
}); // end of test
