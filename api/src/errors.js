// HTTP errors and the mapping from PostgreSQL refusals to HTTP statuses.

// An error the error handler sends with this status and optional extra data.
export function httpError(statusCode, message, details) { // details: e.g. alternatives for a sold-out item
  return Object.assign(new Error(message), { statusCode, details }); // a normal Error with status attached
}

export const PG_STATUS = { // SQLSTATE -> HTTP status
  23505: 409, // unique rule, e.g. table already has an open order
  23514: 422, // check rule, e.g. change on a card payment
  23503: 422, // referenced row does not exist
  23502: 422, // required value missing
  '22P02': 400, // malformed value
}; // end of mapping
