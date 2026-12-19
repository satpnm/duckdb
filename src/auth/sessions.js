import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hashPassword, verifyPassword } from './password.js';
import { requestUsesHttps } from '../http/request-security.js';

const cookie = 'studio_session';
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const token = () => randomBytes(32).toString('base64url');

export class AuthSessions {
  #sessions = new Map();
  #secret = randomBytes(32);
  #pending = 0;

  constructor(config, passwordHash, onClose) {
    this.config = config;
    this.passwordHash = passwordHash;
    this.onClose = onClose;
  }

  static async create(config, onClose = async () => {}) {
    const passwordHash = await hashPassword(config.AUTH_PASSWORD);
    return new AuthSessions(config, passwordHash, onClose);
  }

  #key(value) {
    return createHmac('sha256', this.#secret).update(value).digest('hex');
  }

  #cookieOptions(req) {
    return {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: requestUsesHttps(req),
    };
  }

  read(req) {
    const match = /(?:^|;\s*)studio_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? '');
    const session = match ? this.#sessions.get(this.#key(match[1])) : undefined;
    return session && session.expiresAt > Date.now() ? session : undefined;
  }

  isLive(id) {
    const session = this.#sessions.get(id);
    return Boolean(session && session.expiresAt > Date.now());
  }

  async login(req, res, credentials) {
    const now = Date.now();
    if (this.#pending >= 4) return { status: 429, retryAfter: 1 };
    this.#pending++;
    let verified;
    try {
      verified = await verifyPassword(credentials.password, this.passwordHash);
    } finally {
      this.#pending--;
    }
    if (!verified || this.#key(credentials.username) !== this.#key(this.config.AUTH_USERNAME))
      return { status: 401 };
    if (this.#sessions.size >= 256) await this.sweep();
    if (this.#sessions.size >= 256) return { status: 503 };
    await this.logout(req, res);
    const value = token();
    const id = this.#key(value);
    const expiresAt = now + sessionLifetimeMs;
    const session = { id, username: this.config.AUTH_USERNAME, csrf: token(), expiresAt };
    this.#sessions.set(id, session);
    res.cookie(cookie, value, { ...this.#cookieOptions(req), maxAge: sessionLifetimeMs });
    return { status: 200, session };
  }

  validCsrf(session, value) {
    return (
      typeof value === 'string' &&
      value.length <= 100 &&
      timingSafeEqual(Buffer.from(this.#key(session.csrf)), Buffer.from(this.#key(value)))
    );
  }

  async logout(req, res) {
    const session = this.read(req);
    res.clearCookie(cookie, this.#cookieOptions(req));
    if (session) await this.#remove(session.id);
  }

  async sweep() {
    const now = Date.now();
    await Promise.all(
      [...this.#sessions.values()]
        .filter((session) => session.expiresAt <= now)
        .map((session) => this.#remove(session.id)),
    );
  }

  async #remove(id) {
    if (this.#sessions.delete(id)) await this.onClose(id);
  }
}
