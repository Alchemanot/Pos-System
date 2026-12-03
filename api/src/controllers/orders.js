// Order routes: table map, orders, lines, kitchen/bar screens, voids, cancelling an empty order.
import { tx } from '../db.js'; // transactions
import * as orders from '../models/orders.js'; // order model
import { id, idParam, approver, body } from './schemas.js'; // request schemas

export default async function ordersController(app) { // Fastify plugin
  app.get('/tables', (req) => tx((db) => orders.tables(db, req.user.venueId))); // table map

  app.post('/orders', { schema: { body: body({ table_id: id }) } }, // open an order; no table_id = counter / takeaway
    async (req, reply) => reply.code(201).send(await tx((db) => orders.open(db, req.user, req.body.table_id)))); // the new order

  app.get('/orders/:id', { schema: { params: idParam } }, (req) => tx((db) => orders.get(db, req.user.venueId, req.params.id))); // full order

  app.post('/orders/:id/lines', { schema: { params: idParam, body: body({ // add an item
    menu_item_id: id, // what
    quantity: { type: 'integer', minimum: 1, maximum: 99 }, // how many
    modifier_ids: { type: 'array', items: id, maxItems: 20 }, // extras
  }, ['menu_item_id']) } }, async (req, reply) => reply.code(201).send(await tx((db) => orders.addLine(db, req.user, req.params.id, req.body)))); // the new line

  app.post('/orders/:id/send', { schema: { params: idParam } }, (req) => tx((db) => orders.send(db, req.user, req.params.id))); // new lines -> kitchen/bar

  app.post('/orders/:id/cancel', { schema: { params: idParam } }, (req) => tx((db) => orders.cancel(db, req.user, req.params.id))); // free a table whose bill is empty

  app.get('/kitchen', { schema: { querystring: body({ station: { enum: ['kitchen', 'bar'] } }, ['station']) } }, // KDS and bar screen
    (req) => tx((db) => orders.kitchen(db, req.user.venueId, req.query.station))); // the station's queue

  app.patch('/lines/:id', { schema: { params: idParam, body: body({ status: { enum: ['preparing', 'ready', 'served'] } }, ['status']) } }, // kitchen progress
    (req) => tx((db) => orders.setStatus(db, req.user, req.params.id, req.body.status))); // the updated line

  app.delete('/lines/:id', { schema: { params: idParam } }, (req) => tx((db) => orders.remove(db, req.user, req.params.id))); // unsent lines only

  app.post('/lines/:id/void', { schema: { params: idParam, body: body({ reason: { type: 'string', minLength: 2, maxLength: 200 }, approver }, ['reason']) } }, // void with reason
    (req) => tx((db) => orders.voidLine(db, req.user, req.params.id, req.body))); // the voided line
}
