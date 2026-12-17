import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hashPassword, validPasswordHash, verifyPassword } from './password.js';

const cookie = 'studio_session';
const token = () => randomBytes(32).toString('base64url');

export class AuthSessions {
  #sessions = new Map();
  #attempts = new Map();
  #pending = 0;

  constructor(config, passwordHash, onClose) {
    this.config = config;
    this.passwordHash = passwordHash;
    this.onClose = onClose;
    this.maxAge = config.SESSION_MAX_AGE_HOURS * 3600000;
    this.window = config.LOGIN_LOCKOUT_MINUTES * 60000;
    this.cookieOptions = {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.SESSION_SECURE_COOKIE,
    };
  }

  static async create(config, onClose = async () => {}) {
    const passwordHash = config.AUTH_PASSWORD_HASH ?? (await hashPassword(config.AUTH_PASSWORD));
    if (!validPasswordHash(passwordHash))
      throw new Error('AUTH_PASSWORD_HASH must be a DuckDB Studio scrypt hash');
    return new AuthSessions(config, passwordHash, onClose);
  }

  #key(value) {
    return createHmac('sha256', this.config.SESSION_SECRET).update(value).digest('hex');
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
    this.#pruneAttempts(now);
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const current = this.#attempts.get(ip);
    if (
      (current?.count ?? 0) >= this.config.LOGIN_MAX_ATTEMPTS ||
      this.#pending >= 4 ||
      (this.#attempts.size >= 2048 && !current)
    ) {
      return { status: 429, retryAfter: Math.ceil((current ? current.resetAt - now : this.window) / 1000) };
    }
    this.#attempts.set(ip, { count: (current?.count ?? 0) + 1, resetAt: now + this.window });
    this.#pending++;
    let verified;
    try {
      verified = await verifyPassword(credentials.password, this.passwordHash);
    } finally {
      this.#pending--;
    }
    if (!verified || this.#key(credentials.username) !== this.#key(this.config.AUTH_USERNAME))
      return { status: 401 };
    this.#attempts.delete(ip);
    if (this.#sessions.size >= 256) await this.sweep();
    if (this.#sessions.size >= 256) return { status: 503 };
    await this.logout(req, res);
    const value = token();
    const id = this.#key(value);
    const expiresAt = now + this.maxAge;
    const session = { id, username: this.config.AUTH_USERNAME, csrf: token(), expiresAt };
    this.#sessions.set(id, session);
    res.cookie(cookie, value, { ...this.cookieOptions, maxAge: this.maxAge });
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
    res.clearCookie(cookie, this.cookieOptions);
    if (session) await this.#remove(session.id);
  }

  async sweep() {
    const now = Date.now();
    this.#pruneAttempts(now);
    await Promise.all(
      [...this.#sessions.values()]
        .filter((session) => session.expiresAt <= now)
        .map((session) => this.#remove(session.id)),
    );
  }

  async #remove(id) {
    if (this.#sessions.delete(id)) await this.onClose(id);
  }

  #pruneAttempts(now) {
    for (const [ip, attempt] of this.#attempts) {
      if (attempt.resetAt <= now) this.#attempts.delete(ip);
    }
  }
}
