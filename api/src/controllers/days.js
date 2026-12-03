// Business day routes.
import { tx } from '../db.js'; // transactions
import * as days from '../models/days.js'; // day model
import { approve } from '../models/staff.js'; // manager approval
import { approver, body } from './schemas.js'; // request schemas

export default async function daysController(app) { // Fastify plugin
  app.get('/days/current', (req) => tx(async (db) => ({ day: await days.current(db, req.user.venueId) }))); // open day or null

  app.post('/days', { schema: { body: body({ business_date: { type: 'string', format: 'date' } }, ['business_date']) } }, // open a day
    async (req, reply) => reply.code(201).send(await tx((db) => days.open(db, req.user.venueId, req.body.business_date)))); // 409 if one is open

  app.post('/days/close', { schema: { body: body({ approver }) } }, (req) => tx(async (db) => { // close the open day
    await approve(db, req.user, req.body.approver); // manager only
    return days.close(db, req.user.venueId); // refused while work is unfinished
  })); // end of route
}
