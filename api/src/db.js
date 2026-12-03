// Database access: one connection pool and a transaction helper.
import pg from 'pg'; // PostgreSQL driver

pg.types.setTypeParser(20, Number); // bigint ids and money arrive as numbers (exact below 9e15)
pg.types.setTypeParser(1700, Number); // sum(bigint) returns numeric; the schema has no fractional columns
pg.types.setTypeParser(1082, (v) => v); // date stays 'YYYY-MM-DD'; as a JS Date it became the previous day in UTC+1 JSON

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL }); // one pool for the whole app

// Run fn(client) inside one transaction: everything is kept, or nothing is.
export async function tx(fn) { // fn receives a pg client
  const client = await pool.connect(); // borrow a connection
  try { // always give it back
    await client.query('begin'); // start the transaction
    const result = await fn(client); // do the work
    await client.query('commit'); // keep it
    return result; // hand back the result
  } catch (err) { // something failed
    await client.query('rollback').catch(() => {}); // undo everything; ignore a dead connection
    throw err; // let the error handler answer
  } finally { // in every case
    client.release(); // return the connection to the pool
  }
}
