// Admin PIN, lockout and sessions.
import crypto from 'node:crypto';

export const COOKIE = 'photo_admin';
const MAX_WRONG = 5;
const LOCKOUT_MS = 5 * 60_000;
const MAX_SESSIONS = 20;
const SESSION_SECONDS = 30 * 24 * 3600;

const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();

export class Auth {
  #pin;
  #attempts = new Map(); // address -> { wrong, last, lockedUntil }
  #sessions; // hashes of tokens, oldest first
  #save;
  #now;

  /** Session hashes are saved, so the host stays signed in when the server restarts. */
  constructor({ pin, sessions = [], save = () => {}, now = Date.now }) {
    this.#pin = digest(pin);
    this.#sessions = sessions.filter((s) => typeof s === 'string').slice(-MAX_SESSIONS);
    this.#save = save;
    this.#now = now;
  }

  /** Returns { token }, { wrong, left } or { lockedSeconds }. */
  login(pin, address) {
    const now = this.#now();
    for (const [key, a] of this.#attempts) {
      if (now - a.last >= LOCKOUT_MS) this.#attempts.delete(key);
    }
    const attempt = this.#attempts.get(address) ?? { wrong: 0, last: now, lockedUntil: 0 };
    if (attempt.lockedUntil > now) {
      return { lockedSeconds: Math.ceil((attempt.lockedUntil - now) / 1000) };
    }
    if (!crypto.timingSafeEqual(digest(pin), this.#pin)) {
      attempt.wrong += 1;
      attempt.last = now;
      this.#attempts.set(address, attempt);
      if (attempt.wrong >= MAX_WRONG) {
        attempt.lockedUntil = now + LOCKOUT_MS;
        return { lockedSeconds: LOCKOUT_MS / 1000 };
      }
      return { wrong: true, left: MAX_WRONG - attempt.wrong };
    }
    this.#attempts.delete(address);
    const token = crypto.randomBytes(32).toString('base64url');
    this.#sessions = [...this.#sessions, digest(token).toString('hex')].slice(-MAX_SESSIONS);
    this.#save(this.#sessions);
    return { token };
  }

  cookie(token) {
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
  }

  isAdmin(request) {
    for (const part of (request.headers.cookie ?? '').split(';')) {
      const [name, value] = part.trim().split('=');
      if (name === COOKIE && value && this.#sessions.includes(digest(value).toString('hex'))) return true;
    }
    return false;
  }
}
