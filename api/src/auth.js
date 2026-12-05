// PIN hashing with lockout, and signed sign-in tokens. Built on node:crypto, no extra dependency.
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto'; // Node's built-in crypto

// Hash a PIN for staff.pin_hash as "scrypt$<salt>$<hash>".
export function hashPin(pin) { // pin: 4-digit string
  const salt = randomBytes(16).toString('hex'); // fresh salt per person
  return `scrypt$${salt}$${scryptSync(String(pin), salt, 32).toString('hex')}`; // algorithm, salt and hash together
}

const failures = new Map(); // staffId -> { count, until }
// shortcut: lockout counters live in memory and reset on restart; move them to a table before real service.
export function checkPin(staffId, pin, stored) { // true only for the right PIN on an unlocked person
  const entry = failures.get(staffId) ?? { count: 0, until: 0 }; // current failure record
  if (entry.until > Date.now()) return false; // locked out: refuse without checking
  const [algo, salt, hash] = String(stored).split('$'); // split the stored value
  const expected = Buffer.from(hash ?? '', 'hex'); // stored hash as bytes
  const ok = algo === 'scrypt' && expected.length === 32 && timingSafeEqual(expected, scryptSync(String(pin), salt, 32)); // constant-time compare
  if (ok) { failures.delete(staffId); return true; } // success clears the record
  entry.count += 1; // a 4-digit PIN has only 10,000 values, so count failures
  if (entry.count >= 5) { entry.count = 0; entry.until = Date.now() + 5 * 60_000; } // 5 wrong PINs: locked for 5 minutes
  failures.set(staffId, entry); // remember it
  return false; // wrong PIN
}

// Milliseconds left on a person's lockout; 0 when they may try.
export const lockedFor = (staffId) => Math.max(0, (failures.get(staffId)?.until ?? 0) - Date.now()); // so the screen can say "locked" instead of "wrong PIN"

// Sign claims into "<base64url json>.<base64url hmac>".
export function signToken(claims, secret) { // claims: { staffId, venueId, role, exp }
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url'); // encode the claims
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`; // append the signature
}

// The claims of a valid, unexpired token, or null.
export function verifyToken(token, secret) { // token: text after "Bearer "
  const [body, sig] = String(token ?? '').split('.'); // split body and signature
  if (!body || !sig) return null; // malformed
  const expected = createHmac('sha256', secret).update(body).digest(); // the signature we would make
  const given = Buffer.from(sig, 'base64url'); // the signature sent
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null; // forged
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString()); // decode
  return claims.exp > Date.now() ? claims : null; // expired sessions are refused
}
