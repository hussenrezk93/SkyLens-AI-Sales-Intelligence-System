import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password hashing with scrypt from Node's own crypto module.
 *
 * scrypt is memory-hard, so it resists GPU cracking the way plain SHA never
 * could, and using the built-in avoids a native compilation step on Windows and
 * a third-party dependency for a security-critical primitive.
 *
 * Stored format: `scrypt$N$r$p$<salt-base64>$<hash-base64>`
 * The parameters travel with the hash, so they can be raised later without
 * invalidating existing passwords.
 */

// `promisify` picks the shortest overload, which drops the options argument we
// need for the cost parameters — so the promisified signature is stated here.
const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

const PARAMS = { N: 16_384, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAXMEM = 64 * 1024 * 1024;

export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const derived = await scrypt(plain, salt, KEY_LENGTH, { ...PARAMS, maxmem: MAXMEM });

  return [
    'scrypt',
    PARAMS.N,
    PARAMS.r,
    PARAMS.p,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/**
 * Compares a candidate password against a stored hash in constant time.
 * Returns false rather than throwing on a malformed hash, so a corrupted row
 * cannot be told apart from a wrong password by an attacker.
 */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [, rawN, rawR, rawP, rawSalt, rawHash] = parts as [string, string, string, string, string, string];
  const N = Number(rawN);
  const r = Number(rawR);
  const p = Number(rawP);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;

  let expected: Buffer;
  let salt: Buffer;
  try {
    salt = Buffer.from(rawSalt, 'base64');
    expected = Buffer.from(rawHash, 'base64');
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;

  let actual: Buffer;
  try {
    actual = await scrypt(plain, salt, expected.length, { N, r, p, maxmem: MAXMEM });
  } catch {
    return false;
  }

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Burns roughly the same CPU time as a real verification.
 *
 * Called when the email does not exist, so that "unknown user" and "wrong
 * password" take the same wall-clock time and the login endpoint cannot be used
 * to enumerate accounts.
 */
export async function fakeVerifyPassword(): Promise<void> {
  await scrypt('decoy-password', randomBytes(SALT_LENGTH), KEY_LENGTH, { ...PARAMS, maxmem: MAXMEM });
}
