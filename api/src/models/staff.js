// Staff: roster for the PIN screen, PIN check, manager approval.
import { httpError } from '../errors.js'; // HTTP errors
import { checkPin, lockedFor } from '../auth.js'; // PIN check with lockout

export const MANAGERS = ['supervisor', 'manager', 'owner']; // roles that may approve voids, close the day and read reports

// Active staff for the PIN screen: names only, never hashes. venueId null = every venue.
export async function roster(db, venueId = null) { // returns [{ id, venue_id, name, role }]
  const { rows } = await db.query( // one query
    `select id, venue_id, name, role -- what the PIN screen shows
       from staff -- employees
      where active and ($1::bigint is null or venue_id = $1) -- leavers are hidden; only this hub's venue
      order by name`, // alphabetical
    [venueId], // parameter
  ); // end of query
  return rows; // the roster
}

// Check a PIN; returns the person or throws 401.
export async function verify(db, staffId, pin) { // used for sign-in and for manager approval
  const { rows: [person] } = await db.query( // fetch the stored hash
    'select id, venue_id, name, role, pin_hash from staff where id = $1 and active', // inactive staff cannot sign in
    [staffId], // parameter
  ); // end of query
  if (!person || !checkPin(person.id, pin, person.pin_hash)) { // refused
    const ms = person ? lockedFor(person.id) : 0; // locked out, or just wrong?
    if (ms) throw httpError(429, `Too many wrong PINs for ${person.name}. Try again in ${Math.ceil(ms / 60_000)} min.`); // otherwise the right PIN looks broken
    throw httpError(401, 'wrong PIN or staff member'); // same message for unknown person and wrong PIN
  } // end of refusal
  delete person.pin_hash; // never send the hash out
  return person; // the verified person
}

// A manager may act alone; anyone else needs a manager's PIN on the same device. Returns the approver's id.
export async function approve(db, user, approver) { // approver: { staff_id, pin } from the request, optional
  if (MANAGERS.includes(user.role)) return user.staffId; // managers approve themselves
  if (!approver) throw httpError(403, 'manager approval required'); // UI asks for a manager PIN
  const manager = await verify(db, approver.staff_id, approver.pin); // check the manager's PIN
  if (!MANAGERS.includes(manager.role) || manager.venue_id !== user.venueId) throw httpError(403, 'approver is not a manager here'); // wrong person
  return manager.id; // recorded as approver
}
