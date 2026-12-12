import crypto from "node:crypto";

// Stateless signed-cookie sessions (no session store needed — serverless-friendly).
// The cookie is `payload.hmac`, where payload is base64url({ u, exp }) and the
// HMAC is keyed by SESSION_SECRET (falls back to PM_TOKEN).
export const COOKIE_NAME = "guardian_session";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

function secret() {
  return process.env.SESSION_SECRET || process.env.PM_TOKEN || process.env.GUARDIAN_TOKEN || "";
}

export function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createSession(user) {
  const s = secret();
  if (!s) throw new Error("SESSION_SECRET or PM_TOKEN must be set to sign sessions");
  const payload = Buffer.from(JSON.stringify({ u: user, exp: Date.now() + TTL_MS })).toString("base64url");
  const mac = crypto.createHmac("sha256", s).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

export function readSession(token) {
  const s = secret();
  if (!token || !s) return null;
  const i = token.lastIndexOf(".");
  if (i < 0) return null;
  const payload = token.slice(0, i);
  const mac = token.slice(i + 1);
  const expected = crypto.createHmac("sha256", s).update(payload).digest("base64url");
  const a = Buffer.from(mac), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!o.exp || o.exp < Date.now()) return null;
    return o;
  } catch {
    return null;
  }
}

export function sessionCookie(token, secure) {
  const base = `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(TTL_MS / 1000)}`;
  return secure ? `${base}; Secure` : base;
}

export function clearSessionCookie(secure) {
  const base = `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
  return secure ? `${base}; Secure` : base;
}
