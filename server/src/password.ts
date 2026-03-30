import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const PASSWORD_PREFIX = 'scrypt$';

// Bounds for acceptable scrypt parameters stored in the hash string.
const SCRYPT_MIN_N = 1024;
const SCRYPT_MAX_N = 2 ** 20;
const SCRYPT_MAX_R = 32;
const SCRYPT_MAX_P = 16;
const SCRYPT_MIN_KEY_LENGTH = 32;
const SCRYPT_MAX_KEY_LENGTH = 128;

export function isPasswordHash(value: string) {
  return value.startsWith(PASSWORD_PREFIX);
}

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const cost = 16384;
  const blockSize = 8;
  const parallelization = 1;
  const derived = scryptSync(password, salt, 64, {
    N: cost,
    r: blockSize,
    p: parallelization,
  }).toString('hex');

  return `${PASSWORD_PREFIX}${cost}$${blockSize}$${parallelization}$${salt}$${derived}`;
}

export function verifyPassword(password: string, value: string) {
  if (!isPasswordHash(value)) {
    // Timing-safe comparison to prevent timing attacks against plain-text passwords.
    const a = Buffer.from(password, 'utf8');
    const b = Buffer.from(value, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  const [, costText, blockSizeText, parallelizationText, salt, expectedHex] = value.split('$');
  const n = Number(costText);
  const r = Number(blockSizeText);
  const p = Number(parallelizationText);

  // Validate scrypt parameters to prevent DoS via extreme values or bypass via zeroed params.
  if (
    !Number.isInteger(n) || n < SCRYPT_MIN_N || n > SCRYPT_MAX_N || (n & (n - 1)) !== 0 ||
    !Number.isInteger(r) || r < 1 || r > SCRYPT_MAX_R ||
    !Number.isInteger(p) || p < 1 || p > SCRYPT_MAX_P ||
    !salt || !/^[0-9a-f]+$/.test(expectedHex)
  ) {
    return false;
  }

  const keyLength = expectedHex.length / 2;
  if (!Number.isInteger(keyLength) || keyLength < SCRYPT_MIN_KEY_LENGTH || keyLength > SCRYPT_MAX_KEY_LENGTH) {
    return false;
  }

  const derived = scryptSync(password, salt, keyLength, { N: n, r, p });
  const expected = Buffer.from(expectedHex, 'hex');

  return expected.length === derived.length && timingSafeEqual(expected, derived);
}
