// Menu route for the ordering screens.
import { tx } from '../db.js'; // transactions
import * as menu from '../models/menu.js'; // menu model

export default async function menuController(app) { // Fastify plugin
  app.get('/menu', (req) => tx((db) => menu.get(db, req.user.venueId))); // categories, items, modifiers, sold-out flags
}
