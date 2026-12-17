import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const settings = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(24);
  const digest = await derive(password, salt, 64, settings);
  return `scrypt:${salt.toString('hex')}:${digest.toString('hex')}`;
}

export function validPasswordHash(value) {
  return /^scrypt:[0-9a-f]{48}:[0-9a-f]{128}$/.test(value);
}

export async function verifyPassword(password, encoded) {
  if (!validPasswordHash(encoded)) return false;
  const [, salt, digest] = encoded.split(':');
  const candidate = await derive(password, Buffer.from(salt, 'hex'), 64, settings);
  return timingSafeEqual(candidate, Buffer.from(digest, 'hex'));
}
