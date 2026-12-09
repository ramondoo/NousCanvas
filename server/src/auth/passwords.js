// Password hashing: scrypt with a per-user random salt.
import crypto from 'node:crypto';

/** Hash a plaintext password, returning the salt and hex digest to persist. */
export function makePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

/** Constant-time verification of a password against its stored salt/hash. */
export function checkPassword(password, salt, expected) {
  try {
    const actual = crypto.scryptSync(String(password), salt, 64);
    const exp = Buffer.from(expected, 'hex');
    return actual.length === exp.length && crypto.timingSafeEqual(actual, exp);
  } catch { return false; }
}
