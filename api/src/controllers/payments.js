// Payment and fiscal receipt routes.
import { tx } from '../db.js'; // transactions
import * as payments from '../models/payments.js'; // payment model
import { idParam, approver, body } from './schemas.js'; // request schemas

const money = { type: 'integer', minimum: 0 }; // minor units (1 MKD = 100)

export default async function paymentsController(app) { // Fastify plugin
  app.post('/orders/:id/payments', { schema: { params: idParam, body: body({ // take a tender
    method: { enum: ['cash', 'card'] }, // how
    amount_minor: { type: 'integer', minimum: 1 }, // part of the bill it covers
    tendered_minor: money, // cash handed over, for change
    tip_minor: money, // tip, outside the bill
    idempotency_key: { type: 'string', format: 'uuid' }, // the client's key for this tap: a retry never charges twice
  }, ['method', 'amount_minor', 'idempotency_key']) } }, async (req, reply) => { // handler
    const out = await tx((db) => payments.pay(db, req.user, req.params.id, req.body)); // payment (+ receipt if paid)
    return reply.code(out.replay ? 200 : 201).send(out); // 200 for a replayed tap
  }); // end of route

  app.patch('/payments/:id', { schema: { params: idParam, body: body({ // card terminal outcome
    status: { enum: ['approved', 'declined', 'unknown'] }, // unknown = terminal unreachable after checking its last transaction
    approver, // manager PIN, needed to resolve an unknown payment
  }, ['status']) } }, (req) => tx((db) => payments.result(db, req.user, req.params.id, req.body))); // payment (+ receipt if paid)

  app.get('/receipts/pending', (req) => tx((db) => payments.pendingReceipts(db, req.user.venueId))); // for the fiscal printer driver

  app.patch('/receipts/:id', { schema: { params: idParam, body: body({ // fiscal printer outcome
    status: { enum: ['printed', 'unknown'] }, // unknown = ask the printer before any reprint
    fiscal_number: { type: 'string', minLength: 1, maxLength: 64 }, // legal number from the printer
    approver, // manager PIN, needed to record 'printed'
  }, ['status']) } }, (req) => tx((db) => payments.printed(db, req.user, req.params.id, req.body))); // the updated receipt
}
