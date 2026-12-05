// Manager report routes.
import { tx } from '../db.js'; // transactions
import { httpError } from '../errors.js'; // HTTP errors
import { MANAGERS } from '../models/staff.js'; // who may read reports
import * as reports from '../models/reports.js'; // report model

export default async function reportsController(app) { // Fastify plugin
  app.get('/reports/day', (req) => { // the day's report
    if (!MANAGERS.includes(req.user.role)) throw httpError(403, 'only a manager can see the day report'); // sales and staff numbers are for managers
    return tx((db) => reports.day(db, req.user.venueId)); // open day, else the last closed one
  }); // end of route
}
