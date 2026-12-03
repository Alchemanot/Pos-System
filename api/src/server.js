// Starts the API. Settings come from the environment or from api\.env (see .env.example).
for (const name of ['DATABASE_URL', 'POS_SECRET']) { // required settings
  if (!process.env[name]) throw new Error(`missing ${name}: copy .env.example to .env and fill it in`); // clear message instead of a stack of errors
}
const { buildApp } = await import('./app.js'); // load the app only after the check
const app = buildApp({ logger: true }); // log requests and errors
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' }); // reachable from phones and terminals on the LAN
