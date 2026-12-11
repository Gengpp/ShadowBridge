import crypto from 'node:crypto';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
const MAX_FAILED_ATTEMPTS = 8;
const LOCKOUT_MS = 60 * 1000;

export function hashPin(pin, salt = null) {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), usedSalt, 32).toString('hex');
  return { salt: usedSalt, hash };
}

export function verifyPinHash(pin, salt, expectedHash) {
  if (!pin || !salt || !expectedHash) return false;
  const computed = crypto.scryptSync(String(pin), salt, 32);
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export class PinAuthManager {
  constructor() {
    this.sessions = new Map(); // token -> { ip, expiresAt }
    this.failures = new Map(); // ip -> { count, lockedUntil }
  }

  isLoopback(ip) {
    return ip === '127.0.0.1' || ip === '::1';
  }

  isAuthenticated(req, clientIp, config) {
    if (!config?.pinEnabled || !config?.pinHash || !config?.pinSalt) {
      return true;
    }
    // 本机回环免密（保证本机菜单栏 App 和本机快捷操作无阻）
    if (this.isLoopback(clientIp)) {
      return true;
    }
    const cookies = parseCookies(req.headers?.cookie);
    const token = cookies.sb_session;
    if (!token) return false;
    const sess = this.sessions.get(token);
    if (!sess) return false;
    if (Date.now() > sess.expiresAt) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  login(pin, clientIp, config) {
    if (!config?.pinEnabled || !config?.pinHash || !config?.pinSalt) {
      return { ok: true, token: null };
    }

    const now = Date.now();
    const fail = this.failures.get(clientIp);
    if (fail && fail.lockedUntil > now) {
      const waitSec = Math.ceil((fail.lockedUntil - now) / 1000);
      return { ok: false, error: `错误次数过多，请 ${waitSec} 秒后再试`, locked: true };
    }

    if (!verifyPinHash(pin, config.pinSalt, config.pinHash)) {
      const nextCount = (fail?.count || 0) + 1;
      const lockedUntil = nextCount >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_MS : 0;
      this.failures.set(clientIp, {
        count: nextCount >= MAX_FAILED_ATTEMPTS ? 0 : nextCount,
        lockedUntil,
      });
      return {
        ok: false,
        error: lockedUntil ? 'PIN 码错误次数过多，已锁定 60 秒' : 'PIN 码不正确',
      };
    }

    this.failures.delete(clientIp);
    const token = crypto.randomBytes(24).toString('hex');
    this.sessions.set(token, {
      ip: clientIp,
      expiresAt: now + SESSION_TTL_MS,
    });
    return { ok: true, token };
  }

  logout(req) {
    const cookies = parseCookies(req.headers?.cookie);
    if (cookies.sb_session) {
      this.sessions.delete(cookies.sb_session);
    }
  }

  clearAllSessions() {
    this.sessions.clear();
  }
}
