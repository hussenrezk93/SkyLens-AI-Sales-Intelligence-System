import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { fakeVerifyPassword, hashPassword, verifyPassword } from './password.js';

/**
 * Password hashing.
 *
 * The integration tests only ever exercise the happy path — a correct password
 * and a wrong one. Everything below is the part that decides what happens when
 * the stored hash is not what the code expects, which is where a permissive
 * `catch` or a loose comparison turns into an authentication bypass.
 */

describe('password hashing', () => {
  test('a hash carries its own parameters, so they can be raised later', async () => {
    const hash = await hashPassword('correct-horse-battery');
    const [algorithm, N, r, p, salt, digest] = hash.split('$');

    assert.equal(algorithm, 'scrypt');
    assert.equal(Number(N), 16_384);
    assert.equal(Number(r), 8);
    assert.equal(Number(p), 1);
    assert.ok(Buffer.from(salt!, 'base64').length === 16);
    assert.ok(Buffer.from(digest!, 'base64').length === 64);
  });

  test('the same password hashes differently every time', async () => {
    const [first, second] = await Promise.all([hashPassword('same-input'), hashPassword('same-input')]);

    // A shared salt would let one rainbow table cover every account.
    assert.notEqual(first, second);
    assert.ok(await verifyPassword('same-input', first));
    assert.ok(await verifyPassword('same-input', second));
  });

  test('the plaintext never appears in the stored hash', async () => {
    const hash = await hashPassword('super-secret-value');
    assert.ok(!hash.includes('super-secret-value'));
  });

  test('the correct password verifies and a wrong one does not', async () => {
    const hash = await hashPassword('correct-horse-battery');

    assert.equal(await verifyPassword('correct-horse-battery', hash), true);
    assert.equal(await verifyPassword('correct-horse-batterz', hash), false);
    assert.equal(await verifyPassword('', hash), false);
    assert.equal(await verifyPassword('correct-horse-battery ', hash), false, 'whitespace must matter');
  });

  test('verification is case sensitive', async () => {
    const hash = await hashPassword('CaseSensitive');
    assert.equal(await verifyPassword('casesensitive', hash), false);
  });

  test('unicode and very long passwords round-trip intact', async () => {
    const arabic = 'كلمة-مرور-طويلة-جدا-بالعربية';
    const emoji = 'passphrase-with-🔐-inside';
    const long = 'x'.repeat(200);

    for (const secret of [arabic, emoji, long]) {
      const hash = await hashPassword(secret);
      assert.equal(await verifyPassword(secret, hash), true, `failed for ${secret.slice(0, 20)}`);
    }
  });

  // --- The part that matters: malformed stored hashes ---------------------

  test('a malformed hash is rejected rather than throwing or passing', async () => {
    const malformed = [
      '',
      'not-a-hash',
      'scrypt$16384$8$1', // truncated
      'scrypt$16384$8$1$salt', // missing digest
      'scrypt$16384$8$1$salt$digest$extra', // too many parts
      '$16384$8$1$c2FsdA==$ZGlnZXN0', // no algorithm
      'plaintextpassword',
    ];

    for (const hash of malformed) {
      assert.equal(await verifyPassword('anything', hash), false, `should reject: ${hash}`);
    }
  });

  test('a hash claiming a different algorithm is refused', async () => {
    const real = await hashPassword('secret');
    const swapped = real.replace(/^scrypt/, 'bcrypt');

    // Silently accepting an unknown algorithm would let an attacker who can
    // write to the users table choose a cheap one.
    assert.equal(await verifyPassword('secret', swapped), false);
  });

  test('non-numeric cost parameters are refused', async () => {
    const real = await hashPassword('secret');
    const parts = real.split('$');

    const corrupted = ['scrypt', 'NaN', parts[2], parts[3], parts[4], parts[5]].join('$');
    assert.equal(await verifyPassword('secret', corrupted), false);
  });

  test('an empty salt or digest is refused instead of comparing nothing', async () => {
    const real = await hashPassword('secret');
    const parts = real.split('$');

    const emptySalt = ['scrypt', parts[1], parts[2], parts[3], '', parts[5]].join('$');
    const emptyDigest = ['scrypt', parts[1], parts[2], parts[3], parts[4], ''].join('$');

    // Two zero-length buffers compare equal, so this is the case where a naive
    // implementation would accept any password at all.
    assert.equal(await verifyPassword('secret', emptySalt), false);
    assert.equal(await verifyPassword('anything', emptyDigest), false);
    assert.equal(await verifyPassword('', emptyDigest), false);
  });

  test('a tampered digest of the right length is refused', async () => {
    const real = await hashPassword('secret');
    const parts = real.split('$');
    const digest = Buffer.from(parts[5]!, 'base64');

    digest[0] = digest[0]! ^ 0xff;
    const tampered = [...parts.slice(0, 5), digest.toString('base64')].join('$');

    assert.equal(await verifyPassword('secret', tampered), false);
  });

  test('a hash whose salt was swapped no longer verifies', async () => {
    const [a, b] = await Promise.all([hashPassword('secret'), hashPassword('secret')]);
    const aParts = a.split('$');
    const bParts = b.split('$');

    const swapped = [...aParts.slice(0, 4), bParts[4], aParts[5]].join('$');
    assert.equal(await verifyPassword('secret', swapped), false);
  });

  test('absurd cost parameters fail closed rather than exhausting memory', async () => {
    const real = await hashPassword('secret');
    const parts = real.split('$');

    // scrypt rejects this against maxmem; the point is that it becomes `false`
    // rather than an unhandled rejection that reaches the error handler.
    const huge = ['scrypt', '1073741824', parts[2], parts[3], parts[4], parts[5]].join('$');
    assert.equal(await verifyPassword('secret', huge), false);
  });

  test('the decoy verification costs real time, so login cannot enumerate accounts', async () => {
    const hash = await hashPassword('a-real-password');

    const realStart = performance.now();
    await verifyPassword('a-wrong-password', hash);
    const realCost = performance.now() - realStart;

    const decoyStart = performance.now();
    await fakeVerifyPassword();
    const decoyCost = performance.now() - decoyStart;

    // Generous bounds: this asserts the decoy does the same *kind* of work, not
    // that two timings match, which would be flaky on a shared machine.
    assert.ok(decoyCost > realCost / 5, `decoy was suspiciously cheap: ${decoyCost}ms vs ${realCost}ms`);
    assert.ok(decoyCost < realCost * 5, `decoy was suspiciously expensive: ${decoyCost}ms vs ${realCost}ms`);
  });
});
