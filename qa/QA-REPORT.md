# POS system QA report (2026-12-03)

**Scope:** database schema, REST API (`api/`), staff screens (`web/`).
**Environment:** Windows 11, Node 26.13.1, PostgreSQL 18 on port 5433, throwaway database `pos_qa` (`pos_test` was not touched).

**Verdict:** the P0/P1 bugs (BUG-001 to BUG-005) were **fixed on 2026-12-03** and are covered by `npm test`. P2 and lower are still open.

## What was run

| Suite | Result |
|---|---|
| `db/test.sql` schema self-check | ✅ passed |
| `api` tests (`npm test`, now 12 tests incl. a regression test for BUG-001 to BUG-005) | ✅ 12/12 passed |
| `qa/probes.test.mjs`, new negative and edge-case probes (19 tests) | After the fixes: 10 pass, 9 fail (the open P2–P4 bugs) |
| Browser smoke test of the staff screens, desktop and phone width | ✅ flow works; BUG-001 and BUG-014 reproduced |
| Code review: auth, payments, voids, days, XSS, path traversal | Findings below |

**Re-run the probes:**
1. Create `pos_qa` from `db/schema.sql`.
2. From `api/`, run `node --test ..\qa\probes.test.mjs`.
3. A probe that starts passing means its bug is fixed.

## Bugs

| ID | Sev | Area | Bug | Evidence |
|---|---|---|---|---|
| BUG-003 | ~~P0~~ ✅ fixed | Payments | Cash can be taken while a card payment for the full bill is still pending. The guest pays twice (300 for a 150 bill). `pay()` only counts *approved* payments as already paid. | probe; `api/src/models/payments.js:14` |
| BUG-004 | ~~P0~~ ✅ fixed | Payments / fiscal | A line can be voided while a card payment is pending. The card then captures 230 and the fiscal receipt says 80. | probe |
| BUG-001 | ~~P1~~ ✅ fixed | Voids | After a partial payment, a void or delete can drop the bill below what was paid (due −20). That bill can't be paid (422) or cancelled even by a manager (409). It stays open forever and **the day can never close**. Reproduced in the UI: "Still to pay −35 ден". | probe + browser; `orders.js` `voidLine`/`remove` |
| BUG-002 | ~~P1~~ ✅ fixed | Voids | A void that leaves exactly 0 due doesn't close the bill. Nothing marks it paid or issues the receipt, so it stays open with "Take payment" disabled and blocks day close. | probe; `settle()` only runs after a payment |
| BUG-005 | ~~P1~~ ✅ fixed | Access control | Any signed-in staff member can mark a pending card payment "approved" with no terminal or manager, and the bill closes with a receipt and no money. Likewise any role can mark a fiscal receipt printed with any number, open the day, and take payments (kitchen staff included). The code marks this as a stand-in for the terminal driver. | probe; `payments.js:28` |
| BUG-006 | P2 | Auth | Anyone on the network can lock any staff member out. `/staff` is public and lists the ids, and 5 wrong PINs on the public `/login` lock that person for 5 minutes, repeatable all day. | probe; `auth.js:12` |
| BUG-007 | P2 | Auth | Tokens stay valid for up to 12 h after a staff member is deactivated or changes role. Sign-out only forgets the token on the device. | probe; `app.js:18` |
| BUG-008 | P3 | Auth | Manager-approval answers reveal whether a colleague's PIN is right: wrong PIN → 401, right PIN of a non-manager → 403. The lockout limits the guessing. | probe; `staff.js:35` |
| BUG-009 | P3 | Multi-venue | Sending another venue's table id answers 409 and gives that venue's open order id instead of 404. The table check query has no venue filter. | probe; `orders.js:35` |
| BUG-010 | P3 | Payments | Rare race: the same retry key sent twice at once can make the second request answer 409 "order is not open" instead of a replay. No double charge happens. | probe (1 of 8 runs) |
| BUG-011 | P3 | Payments | Cash with a tip: change ignores the tip (100 handed, 80 bill, 10 tip → 20 change), so the drawer is short by the tip. API only; the screens send no tips. | probe |
| BUG-012 | P3 | Validation | Money fields have no maximum. A huge `tendered_minor` or `tip_minor` gives a 500 (bigint overflow) instead of 400. | probe |
| BUG-013 | P3 | Business day | After closing a day, an earlier date (e.g. last month) can be opened and sold into. | probe |
| BUG-014 | ~~P3~~ ✅ fixed by BUG-001 | UI | On a bill with negative due, the pay panel shows "This payment −35 ден", a "−35" quick button and an enabled "Charge −35 ден". Tapping it shows the raw text "body/amount_minor must be >= 1". Goes away with BUG-001. | browser |
| BUG-017 | P3 | UI | Counter orders (`POST /orders` with no table) appear nowhere on the screens. One created via the API blocks day close and staff can't find it. | code review |
| BUG-018 | P3 | Business day | Race: an order opened while the day is closing can land on the closed day. Nothing locks the day between `open()` and `close()`. | code review, not executed |
| BUG-015 | P4 | API | Unknown address without a token answers 401 "sign in with your PIN" instead of 404. | probe |
| BUG-016 | P4 | API | A missing `/web/*.js` file answers 500 instead of 404. | probe |

## Fixes applied (P0/P1)

1. **BUG-003:** `pay()` treats card payments still waiting on the terminal (pending or unknown) as already paid. Nothing more can be taken until the card is approved or declined.
2. **BUG-004 and BUG-001:** a void or delete now locks the order. It is refused (409) if the bill would fall below what is paid or in flight, and the whole change rolls back. Refunds don't exist yet.
3. **BUG-002:** after a void or delete, a bill with exactly 0 left to pay closes and gets its fiscal receipt. A bill with no money taken is still closed with Cancel.
4. **BUG-005:** recording a fiscal receipt as "printed" needs a manager, and each one is written to `audit_log`. Card payments do **not** need a manager (decided 2026-12-03: a manager at every card tap is too much friction at the till). Staff record what the terminal shows, the same trust as cash. Every card approval is written to `audit_log` with who recorded it, and the end-of-day terminal batch total catches mismatches. A manager is still needed to resolve a card payment whose outcome is unknown. Both are marked `shortcut:` until the terminal and printer drivers report the results themselves.

## Passed / working as intended

- One open order per table, also under a race (unique index).
- One open day per venue.
- Price, modifiers, tax and station are copied into each order line.
- Sold-out items are refused and alternatives are offered.
- Unsent lines can be deleted; sent lines need a void, and a void needs a manager and is audited.
- Cancel only works when the bill is empty.
- Payments retry safely with the same key. Parallel payments on one bill charge once.
- One fiscal receipt per bill, printed once and only with its number.
- The day refuses to close while work is unfinished.
- Impossible dates are refused.
- HTML escaping on every screen.
- Path tricks on `/web/` are refused.
- The `POS_SECRET` in `api/.env` is strong.
- **UI:** PIN sign-in by keypad and keyboard, open day, open table, item options (300 ден), split between 2 payers (265 each), void with manager PIN, kitchen and bar routing, phone layout.

## Not covered / known limits

- Plain HTTP on the LAN: PINs and tokens travel unencrypted. No CSP or frame-blocking headers.
- PIN lockout counters reset when the server restarts. This is already marked `shortcut:` in the code.
- No load testing. No real card terminal or fiscal printer. Offline mode isn't built yet (also marked `shortcut:`).
