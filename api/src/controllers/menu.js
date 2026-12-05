// Menu routes: the ordering screens' menu, and the public guest menu behind the table QR codes.
import { tx } from '../db.js'; // transactions
import { httpError } from '../errors.js'; // HTTP errors
import * as menu from '../models/menu.js'; // menu model

export default async function menuController(app) { // Fastify plugin
  app.get('/menu', (req) => tx((db) => menu.get(db, req.user.venueId))); // categories, items, modifiers, sold-out flags

  app.get('/guest/menu', { config: { public: true } }, async () => { // guests' phones: no sign-in
    const venueId = Number(process.env.VENUE_ID); // only the venue this hub serves, never one chosen by the caller
    const out = venueId > 0 && await tx((db) => menu.guest(db, venueId)); // its name and menu
    if (!out) throw httpError(404, 'this hub has no menu to show; set VENUE_ID in api/.env'); // hub not pinned to a venue
    return out; // { venue, menu }
  }); // end of route
}
