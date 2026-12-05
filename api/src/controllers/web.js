// Serves the staff screens (the web/ folder) from the hub, so tills, phones and kitchen screens need only the hub's address.
import { readFile } from 'node:fs/promises'; // built-in file reading, no static-file dependency

const WEB = new URL('../../../web/', import.meta.url); // project-root web/ folder
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' }; // served file types
const file = { type: 'object', required: ['file'], properties: { file: { type: 'string', pattern: '^[a-z]+\\.(css|js)$' } } }; // plain names only: no "../"

export default async function webController(app) { // Fastify plugin
  const send = async (reply, name) => reply.type(TYPES[name.split('.').pop()]).header('cache-control', 'no-cache').send(await readFile(new URL(name, WEB))); // file with its type; no-cache so updates show at once
  app.get('/', { config: { public: true } }, (req, reply) => send(reply, 'index.html')); // the app shell; it signs in by itself
  app.get('/guest', { config: { public: true } }, (req, reply) => send(reply, 'guest.html')); // the guest menu behind the table QR codes
  app.get('/web/:file', { config: { public: true }, schema: { params: file } }, (req, reply) => send(reply, req.params.file)); // scripts and styles; a missing file answers 500, not a listing
}
