// Sign-in routes: the PIN screen roster and PIN login.
// shortcut: any device on the network may sign in; add device enrolment (certificate) before real service.
import { tx } from '../db.js'; // transactions
import { signToken } from '../auth.js'; // sign-in tokens
import { httpError } from '../errors.js'; // HTTP errors
import * as staff from '../models/staff.js'; // staff model
import { id, pin, body } from './schemas.js'; // request schemas

const venue = () => process.env.VENUE_ID || null; // the venue this hub serves (.env); unset = all venues

export default async function authController(app) { // Fastify plugin
  app.get('/staff', { config: { public: true } }, () => tx((db) => staff.roster(db, venue()))); // who can sign in here

  app.post('/login', { config: { public: true }, schema: { body: body({ staff_id: id, pin }, ['staff_id', 'pin']) } }, (req) => tx(async (db) => { // PIN sign-in
    const person = await staff.verify(db, req.body.staff_id, req.body.pin); // PIN check with lockout
    if (venue() && String(person.venue_id) !== venue()) throw httpError(401, 'wrong PIN or staff member'); // staff of another venue cannot sign in on this hub
    const exp = Date.now() + 12 * 3600_000; // one shift
    const token = signToken({ staffId: person.id, venueId: person.venue_id, role: person.role, exp }, process.env.POS_SECRET); // signed session
    return { token, staff: person, expires_at: new Date(exp).toISOString() }; // the client keeps the token
  })); // end of route
}
