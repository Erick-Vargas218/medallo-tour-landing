import { createHash } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; }
}

const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' };

export const reply = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { ...BASE_HEADERS, ...headers } });

export async function jsonBody(request, max = 32768) {
  const type = request.headers.get('content-type') || '';
  if (!type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'JSON_REQUIRED');
  const text = await request.text();
  if (Buffer.byteLength(text) > max) throw new HttpError(413, 'BODY_TOO_LARGE');
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('shape');
    return value;
  } catch { throw new HttpError(400, 'INVALID_JSON'); }
}

// Las peticiones que modifican datos deben venir del propio sitio.
export function requireSameOrigin(request, config) {
  const origin = request.headers.get('origin');
  if (!origin || !config.allowedOrigins.includes(origin)) throw new HttpError(403, 'ORIGIN_NOT_ALLOWED');
  return origin;
}

export function requestOrigin(request, config) {
  const origin = request.headers.get('origin');
  return origin && config.allowedOrigins.includes(origin) ? origin : config.allowedOrigins[0];
}

export function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Identificador de cliente para límites de uso: nunca se guarda la IP en claro.
export function clientKey(request) {
  const ip = request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  return createHash('sha256').update('mt-rl:' + ip).digest('hex').slice(0, 32);
}

export async function endpoint(fn) {
  try { return await fn(); }
  catch (error) {
    if (error instanceof HttpError) return reply({ error: error.code, ...error.extra }, error.status);
    console.error('Commerce request failed:', error && (error.code || error.name), error && error.message);
    return reply({ error: 'SERVICE_UNAVAILABLE' }, 503);
  }
}
