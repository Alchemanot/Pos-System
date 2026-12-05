// Builds the REST API. MVC: models = SQL modules, controllers = Fastify routes, view = the JSON response.
import Fastify from 'fastify'; // HTTP framework with built-in JSON-schema validation
import { verifyToken } from './auth.js'; // sign-in tokens
import { PG_STATUS } from './errors.js'; // database refusal -> HTTP status
import authController from './controllers/auth.js'; // /staff, /login
import daysController from './controllers/days.js'; // /days
import menuController from './controllers/menu.js'; // /menu
import ordersController from './controllers/orders.js'; // /tables, /orders, /lines, /kitchen
import paymentsController from './controllers/payments.js'; // /payments, /receipts
import reportsController from './controllers/reports.js'; // /reports: manager numbers
import guestController from './controllers/guest.js'; // /guest/*: QR menu and guest orders
import webController from './controllers/web.js'; // / and /web/*: the staff screens

export function buildApp({ logger = false } = {}) { // returns a Fastify instance ready to listen
  const app = Fastify({ logger }); // the server
  app.decorateRequest('user', null); // signed-in staff member: { staffId, venueId, role }

  app.addHook('onRequest', async (req, reply) => { // runs before every route
    if (req.routeOptions.config?.public) return; // /staff and /login need no token
    req.user = verifyToken(req.headers.authorization?.replace(/^Bearer /, ''), process.env.POS_SECRET); // decode the session
    if (!req.user) return reply.code(401).send({ error: 'sign in with your PIN' }); // missing, forged or expired
  }); // end of hook

  app.setErrorHandler((err, req, reply) => { // one error format for every client
    const status = err.statusCode ?? PG_STATUS[err.code] ?? 500; // HTTP status
    if (status >= 500) req.log.error(err); // unexpected: log it
    return reply.code(status).send({ // error body
      error: status >= 500 ? 'internal error' : err.message, // never leak internals
      constraint: err.constraint, // which database rule refused it, if any
      details: err.details ?? err.validation, // e.g. alternatives for a sold-out item, or validation errors
    }); // end of body
  }); // end of handler

  app.register(authController); // sign-in
  app.register(daysController); // business days
  app.register(menuController); // menu
  app.register(ordersController); // orders and lines
  app.register(paymentsController); // payments and receipts
  app.register(reportsController); // manager report
  app.register(guestController); // guest menu and orders
  app.register(webController); // staff screens
  return app; // ready
}
