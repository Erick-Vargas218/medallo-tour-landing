// Acceso privado: hash de contraseñas (scrypt) y sesiones firmadas para operación,
// y tokens de acceso de clientes a sus órdenes.
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const PARAMS = { N: 32768, r: 8, p: 1 };
const MAXMEM = 96 * 1024 * 1024;
const b64 = buf => Buffer.from(buf).toString('base64url');

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12) throw new Error('PASSWORD_TOO_SHORT');
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, { ...PARAMS, maxmem: MAXMEM });
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${b64(salt)}$${b64(key)}`;
}

const DUMMY = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function verifyPassword(password, stored) {
  const parts = String(stored || DUMMY).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64url');
  if (expected.length !== 32 || typeof password !== 'string' || password.length > 200) return false;
  const key = await scrypt(password, Buffer.from(salt, 'base64url'), 32, { N: Number(N), r: Number(r), p: Number(p), maxmem: MAXMEM });
  return timingSafeEqual(key, expected) && Boolean(stored);
}

export const SESSION_COOKIE = 'mt_ops';
const SESSION_MS = 10 * 3600 * 1000;
const fingerprint = hash => createHash('sha256').update(hash).digest('base64url').slice(0, 12);
const sign = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');

export function createSession(user, config, now = Date.now()) {
  const data = b64(JSON.stringify({ u: user.name, f: fingerprint(user.hash), exp: now + SESSION_MS }));
  return data + '.' + sign(data, config.adminSecret);
}

// Devuelve el usuario vigente o null. Cambiar la contraseña invalida sus sesiones.
export function readSession(value, config, now = Date.now()) {
  if (!config.adminEnabled || typeof value !== 'string' || value.length > 512) return null;
  const [data, mac] = value.split('.');
  if (!data || !mac) return null;
  const expected = Buffer.from(sign(data, config.adminSecret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let claims;
  try { claims = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')); } catch { return null; }
  const user = config.adminUsers.get(claims.u);
  if (!user || claims.exp < now || claims.f !== fingerprint(user.hash)) return null;
  return { name: user.name, role: user.role };
}

export function sessionCookie(value, config, maxAgeSeconds = SESSION_MS / 1000) {
  const secure = config.allowedOrigins.every(o => o.startsWith('https://')) ? '; Secure' : '';
  return `${SESSION_COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

// Tokens de clientes: el navegador genera 32 bytes aleatorios; el servidor guarda solo el hash.
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const tokenHash = token => createHash('sha256').update('mt-order:' + token).digest('hex');
export function tokenMatches(token, hash) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token) || typeof hash !== 'string') return false;
  const a = Buffer.from(tokenHash(token), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
