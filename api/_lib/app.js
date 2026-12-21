// Enrutador común para las funciones de Vercel, el servidor local y las pruebas.
import { CATALOG_VERSION } from '../../js/catalog.js';
import { HttpError, reply, jsonBody, requireSameOrigin, requestOrigin, cookies, clientKey, endpoint } from './http.js';
import { createSession, readSession, sessionCookie, verifyPassword, SESSION_COOKIE } from './auth.js';
import {
  createCheckout, customerOrder, payExisting, handleWebhook, saveTraveler, pdfData,
  adminList, adminOrder, adminAction, adminPassport, rateLimit
} from './orders.js';
import { orderPdf } from './pdf.js';

const MIN = 60000;
const PRIVATE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' };

function bearer(request) {
  const value = request.headers.get('authorization') || '';
  return value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createApp({ db: getDb, config, bold, now = Date.now }) {
  const context = async () => ({ db: await getDb(), config, bold, now });

  function requireAdmin(request) {
    if (!config.adminEnabled) throw new HttpError(503, 'ADMIN_DISABLED');
    const user = readSession(cookies(request)[SESSION_COOKIE], config, now());
    if (!user) throw new HttpError(401, 'LOGIN_REQUIRED');
    return user;
  }

  const routes = {
    async 'GET /api/config'() {
      return reply({ paymentsEnabled: config.paymentsEnabled, env: config.boldEnv, policyVersion: config.policyVersion,
        catalogVersion: CATALOG_VERSION, linkMinutes: config.linkMinutes });
    },

    async 'POST /api/checkout'(request) {
      const origin = requireSameOrigin(request, config);
      const ctx = await context();
      await rateLimit(ctx.db, 'checkout:' + clientKey(request), 20, 10 * MIN, now());
      const input = await jsonBody(request);
      return reply(await createCheckout(ctx, input, origin));
    },

    async 'GET /api/order'(request, url) {
      const ctx = await context();
      await rateLimit(ctx.db, 'order:' + clientKey(request), 240, 10 * MIN, now());
      return reply(await customerOrder(ctx, url.searchParams.get('id'), bearer(request)));
    },

    async 'POST /api/order'(request) {
      const origin = requireSameOrigin(request, config);
      const ctx = await context();
      await rateLimit(ctx.db, 'pay:' + clientKey(request), 20, 10 * MIN, now());
      const input = await jsonBody(request, 4096);
      if (input.action !== 'pay') throw new HttpError(422, 'UNKNOWN_ACTION');
      return reply(await payExisting(ctx, input.id, bearer(request), origin));
    },

    // Datos de un viajero (después del pago). Incluye la foto del pasaporte (máx. 2,5 MB).
    async 'POST /api/traveler'(request) {
      requireSameOrigin(request, config);
      const ctx = await context();
      await rateLimit(ctx.db, 'traveler:' + clientKey(request), 60, 10 * MIN, now());
      const input = await jsonBody(request, 4 * 1024 * 1024);
      return reply(await saveTraveler(ctx, input.id, bearer(request), input));
    },

    async 'GET /api/order-pdf'(request, url) {
      const ctx = await context();
      await rateLimit(ctx.db, 'pdf:' + clientKey(request), 30, 10 * MIN, now());
      const data = await pdfData(ctx, url.searchParams.get('id'), bearer(request));
      const lang = url.searchParams.get('lang') === 'en' ? 'en' : (url.searchParams.get('lang') === 'es' ? 'es' : data.order.lang);
      const bytes = await orderPdf({ ...data, lang, now: now() });
      return new Response(bytes, { status: 200, headers: { ...PRIVATE, 'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="Medallo-Tour-${data.order.reference}.pdf"` } });
    },

    // Bold envía el cuerpo original; la firma se valida sobre ese texto exacto.
    async 'POST /api/bold-webhook'(request) {
      const raw = await request.text();
      if (Buffer.byteLength(raw) > 65536) throw new HttpError(413, 'BODY_TOO_LARGE');
      const ctx = await context();
      return reply(await handleWebhook(ctx, raw, request.headers.get('x-bold-signature')));
    },

    async 'POST /api/admin/login'(request) {
      requireSameOrigin(request, config);
      if (!config.adminEnabled) throw new HttpError(503, 'ADMIN_DISABLED');
      const ctx = await context();
      const input = await jsonBody(request, 2048);
      const name = typeof input.user === 'string' ? input.user.trim().toLowerCase() : '';
      await rateLimit(ctx.db, 'login:' + clientKey(request), 10, 15 * MIN, now());
      await rateLimit(ctx.db, 'login-user:' + name.slice(0, 32), 10, 15 * MIN, now());
      const user = config.adminUsers.get(name);
      const ok = await verifyPassword(input.password, user && user.hash);
      if (!user || !ok) throw new HttpError(401, 'INVALID_CREDENTIALS');
      return reply({ user: user.name, role: user.role }, 200, { 'Set-Cookie': sessionCookie(createSession(user, config, now()), config) });
    },

    async 'POST /api/admin/logout'(request) {
      requireSameOrigin(request, config);
      return reply({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', config, 0) });
    },

    async 'GET /api/admin/session'(request) {
      const user = requireAdmin(request);
      return reply({ user: user.name, role: user.role, env: config.boldEnv, paymentsEnabled: config.paymentsEnabled, missing: config.missing });
    },

    async 'GET /api/admin/orders'(request, url) {
      requireAdmin(request);
      return reply({ orders: await adminList(await context(), url.searchParams.get('filter') || 'all') });
    },

    async 'GET /api/admin/order'(request, url) {
      requireAdmin(request);
      return reply(await adminOrder(await context(), url.searchParams.get('id')));
    },

    async 'GET /api/admin/passport'(request, url) {
      const user = requireAdmin(request);
      const photo = await adminPassport(await context(), user, url.searchParams.get('order'), url.searchParams.get('n'));
      return new Response(photo.bytes, { status: 200, headers: { ...PRIVATE, 'Content-Type': photo.mime, 'Content-Disposition': 'inline',
        'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" } });
    },

    async 'POST /api/admin/action'(request) {
      requireSameOrigin(request, config);
      const user = requireAdmin(request);
      const input = await jsonBody(request, 8192);
      return reply(await adminAction(await context(), user, input));
    }
  };

  return request => endpoint(async () => {
    const url = new URL(request.url);
    const route = routes[request.method + ' ' + url.pathname.replace(/\/$/, '')];
    if (!route) {
      const known = Object.keys(routes).some(k => k.endsWith(' ' + url.pathname.replace(/\/$/, '')));
      throw new HttpError(known ? 405 : 404, known ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND');
    }
    return route(request, url);
  });
}
