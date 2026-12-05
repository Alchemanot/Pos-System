// Guest routes: the public QR menu and its orders, and the waiters' queue of guest orders.
import { tx } from '../db.js'; // transactions
import { httpError } from '../errors.js'; // HTTP errors
import * as guest from '../models/guest.js'; // guest ordering model
import { id, idParam, body } from './schemas.js'; // request schemas

const token = { type: 'string', pattern: '^[0-9a-f]{32}$' }; // the table secret in a QR code
const open = { config: { public: true } }; // guests have no sign-in

// The venue this hub serves; guests can never pick another one.
function venue() { // from api/.env
  const v = Number(process.env.VENUE_ID); // pinned venue
  if (!(v > 0)) throw httpError(404, 'this hub has no guest menu; set VENUE_ID in api/.env'); // hub not pinned
  return v; // its id
}

export default async function guestController(app) { // Fastify plugin
  app.get('/guest/menu', { ...open, schema: { querystring: body({ t: token }) } }, async (req) => { // menu, plus the table when the QR code is valid
    const out = await tx((db) => guest.guestMenu(db, venue(), req.query.t)); // { venue, table, ordering, menu }
    if (!out) throw httpError(404, 'this hub has no guest menu; set VENUE_ID in api/.env'); // venue missing
    return out; // the page draws from this
  }); // end of route

  app.post('/guest/requests', { ...open, schema: { body: body({ // a guest sends an order
    t: token, // which table
    items: { type: 'array', minItems: 1, maxItems: 30, items: body({ menu_item_id: id, quantity: { type: 'integer', minimum: 1, maximum: 20 } }, ['menu_item_id', 'quantity']) }, // what
  }, ['t', 'items']) } }, async (req, reply) => reply.code(201).send(await tx((db) => guest.request(db, venue(), req.body.t, req.body.items)))); // { key, status }

  app.get('/guest/requests/:key', { ...open, schema: { params: body({ key: { type: 'string', format: 'uuid' } }, ['key']) } }, // the guest follows the order
    (req) => tx((db) => guest.status(db, venue(), req.params.key))); // pending, accepted or declined

  app.get('/guest-requests', (req) => tx((db) => guest.pending(db, req.user.venueId))); // waiters' queue
  app.post('/guest-requests/:id/accept', { schema: { params: idParam } }, (req) => tx((db) => guest.accept(db, req.user, req.params.id))); // onto the bill and to the kitchen
  app.post('/guest-requests/:id/decline', { schema: { params: idParam } }, (req) => tx((db) => guest.decline(db, req.user, req.params.id))); // nothing billed
}
