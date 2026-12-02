import nodeTest from 'node:test';
let test = nodeTest;
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { configuration } from '../api/_lib/config.js';
import { sqliteDatabase, initialize } from '../api/_lib/db.js';
import { mockBoldClient, BoldError, signBody, createLinkBody, validSignature } from '../api/_lib/bold.js';
import { createApp } from '../api/_lib/app.js';
import { hashPassword } from '../api/_lib/auth.js';
import { dateBounds } from '../js/catalog.js';

const ORIGIN = 'http://127.0.0.1:4173';
const START = Date.parse('2026-11-28T15:00:00Z');
const PASSWORD = 'clave-de-pruebas-123';
let hashes;
// La misma suite se ejecuta con SQLite (local) y con PostgreSQL (PGlite) – ver api-postgres.test.mjs.
const DIALECT = new URL(import.meta.url).search === '?postgres' ? 'postgres' : 'sqlite';
async function makeDb() {
  if (DIALECT === 'sqlite') return sqliteDatabase(':memory:');
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite({ parsers: { 20: v => Number(v) } });
  const wrap = q => async (sql, params = []) => { const r = await q.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; };
  const adapter = { dialect: 'postgres', query: wrap(pg), close: () => pg.close(),
    transaction: fn => pg.transaction(tx => fn({ dialect: 'postgres', query: wrap(tx) })) };
  await initialize(adapter);
  return adapter;
}
const _test = nodeTest;
test = (name, fn) => _test('[' + DIALECT + '] ' + name, fn);

function nextDay(weekday) {
  const d = new Date(dateBounds(new Date(START)).min + 'T12:00:00Z');
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const MON = nextDay(1);
const SHOP2 = { tourId: 'shop', variantId: 'standard', people: 2, date: MON, pickup: 'Hotel Poblado', time: '09:00' };
const NOCHE4 = { tourId: 'noche', variantId: 'standard', people: 4, date: MON, pickup: 'Hotel Poblado' };

async function setup(overrides = {}) {
  hashes ||= { ops: await hashPassword(PASSWORD), ver: await hashPassword(PASSWORD) };
  const env = {
    BOLD_ENV: 'test', BOLD_MOCK: 'true', PAYMENTS_ENABLED: 'true', APP_ORIGIN: ORIGIN,
    ADMIN_USERS: `ops:operator:${hashes.ops};ver:viewer:${hashes.ver}`, ADMIN_SESSION_SECRET: 's'.repeat(40)
  };
  const config = { ...configuration(env), ...overrides };
  const db = await makeDb();
  const bold = mockBoldClient({ origin: ORIGIN });
  const clock = { t: START };
  const app = createApp({ db: async () => db, config, bold, now: () => clock.t });
  const call = async (method, path, body, headers = {}) => {
    const res = await app(new Request(ORIGIN + path, {
      method, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }
    }));
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { app, db, bold, clock, config, call };
}

const token = () => randomBytes(32).toString('base64url');
function checkoutBody(items, extra = {}) {
  return {
    idempotencyKey: randomBytes(16).toString('base64url'), accessToken: token(), lang: 'es',
    customer: { name: 'Ana Pérez', phone: '+57 300 123 4567' }, acceptPolicy: true, policyVersion: 'borrador-pruebas',
    expected: { total: 620000, deposit: 140000, charge: 149800 }, items, ...extra
  };
}
const orderGet = (s, id, tk) => s.call('GET', '/api/order?id=' + id, undefined, { authorization: 'Bearer ' + tk });
const linkOf = url => url.split('/').pop();
async function webhook(s, raw, secret = '') {
  return s.call('POST', '/api/bold-webhook', raw, { 'x-bold-signature': signBody(raw, secret) });
}

test('Bold: cuerpo del link con importe cerrado y expiration_date numérico en nanosegundos', () => {
  const expiresAt = START + 30 * 60000;
  const raw = createLinkBody({ amount: 140000, reference: 'MT261128-ABCDEF-1', description: 'Anticipo', expiresAt, callbackUrl: 'https://medallotour.com/pedido.html?pedido=x' });
  assert.match(raw, /"expiration_date":\d{19}[,}]/, 'número entero, sin comillas');
  const body = JSON.parse(raw);
  assert.equal(body.amount_type, 'CLOSE');
  assert.deepEqual(body.amount, { currency: 'COP', total_amount: 140000, tip_amount: 0 });
  assert.equal(BigInt(raw.match(/"expiration_date":(\d+)/)[1]), BigInt(expiresAt) * 1000000n);
  assert.equal(body.callback_url, 'https://medallotour.com/pedido.html?pedido=x');
  assert.ok(!('callback_url' in JSON.parse(createLinkBody({ amount: 1000, reference: 'r', description: 'dd', expiresAt, callbackUrl: 'http://127.0.0.1/x' }))));
});

test('Bold: firma del webhook sobre el cuerpo original en base64', () => {
  const raw = '{"id":"a","type":"SALE_APPROVED"}';
  const sig = signBody(raw, 'secreta');
  assert.ok(validSignature(raw, sig, 'secreta'));
  assert.ok(!validSignature(raw + ' ', sig, 'secreta'), 'cualquier cambio del cuerpo invalida la firma');
  assert.ok(!validSignature(raw, sig, ''), 'llave de pruebas distinta');
  assert.ok(validSignature(raw, signBody(raw, ''), ''), 'pruebas: llave vacía');
  assert.ok(!validSignature(raw, 'zz', 'secreta'));
});

test('Configuración: producción exige llaves de producción y base de datos', () => {
  const prod = configuration({ VERCEL: '1', VERCEL_ENV: 'production', PAYMENTS_ENABLED: 'true', APP_ORIGIN: 'https://www.medallotour.com', BOLD_ENV: 'test', BOLD_IDENTITY_KEY: 'k' });
  assert.equal(prod.paymentsEnabled, false);
  assert.ok(prod.missing.includes('BOLD_ENV=production'));
  assert.ok(prod.missing.includes('DATABASE_URL'));
  const mock = configuration({ VERCEL: '1', VERCEL_ENV: 'preview', BOLD_MOCK: 'true', PAYMENTS_ENABLED: 'true', DATABASE_URL: 'x', VERCEL_URL: 'a.vercel.app' });
  assert.equal(mock.paymentsEnabled, false, 'el simulador nunca funciona en Vercel');
  const preview = configuration({ VERCEL: '1', VERCEL_ENV: 'preview', PAYMENTS_ENABLED: 'true', DATABASE_URL: 'x', DATABASE_CA_CERT: 'pem', BOLD_IDENTITY_KEY: 'k', VERCEL_BRANCH_URL: 'b.vercel.app' });
  assert.equal(preview.paymentsEnabled, true);
  assert.equal(preview.webhookSecret, '', 'pruebas: Bold firma con llave vacía');
  assert.deepEqual(preview.allowedOrigins, ['https://b.vercel.app']);
  const full = configuration({ VERCEL: '1', VERCEL_ENV: 'production', PAYMENTS_ENABLED: 'true', APP_ORIGIN: 'https://www.medallotour.com', DATABASE_URL: 'x?sslmode=require',
    BOLD_ENV: 'production', BOLD_IDENTITY_KEY: 'k', BOLD_SECRET_KEY: 's', BOLD_MERCHANT_ID: 'm', BOOKING_POLICY_VERSION: 'v1' });
  assert.equal(full.paymentsEnabled, true);
  assert.equal(full.webhookSecret, 's');
});

test('Checkout: Shopping 2 + Noche 4 cobra 140.000 de anticipo + 9.800 de tasa de servicio (7%)', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.payment.state, 'redirect');
  const link = s.bold.links.get(linkOf(res.body.payment.url));
  assert.equal(link.total, 149800, 'Bold cobra anticipo + tasa');
  assert.match(link.reference, /^MT\d{6}-[A-Z2-9]{6}-1$/);
  const order = await orderGet(s, res.body.orderId, body.accessToken);
  assert.equal(order.status, 200);
  assert.equal(order.body.total, 620000);
  assert.equal(order.body.deposit, 140000);
  assert.equal(order.body.serviceFee, 9800);
  assert.equal(order.body.charge, 149800);
  assert.equal(order.body.balance, 480000);
  assert.deepEqual(order.body.items.map(i => i.serviceFee), [7000, 2800]);
  assert.equal(order.body.travelers, null, 'los viajeros se piden después de pagar');
  assert.equal(order.body.status, 'awaiting_payment');
  assert.equal(order.body.items.length, 2);
  assert.equal(order.body.items[0].bookingStatus, 'pending_review');
});

test('Checkout: importes manipulados desde el navegador no se cobran', async () => {
  const s = await setup();
  const tampered = checkoutBody([{ ...SHOP2, total: 1000, deposit: 1000 }, NOCHE4], { expected: { total: 1000, deposit: 1000, charge: 1000 } });
  const res = await s.call('POST', '/api/checkout', tampered);
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'PRICE_CHANGED');
  assert.deepEqual(res.body.quote, { total: 620000, deposit: 140000, serviceFee: 9800, charge: 149800, balance: 480000 });
  assert.equal(s.bold.calls.create, 0);
  // Los importes por línea enviados por el cliente se ignoran siempre.
  const ok = await s.call('POST', '/api/checkout', checkoutBody([{ ...SHOP2, deposit: 1 }, { ...NOCHE4, total: 1 }]));
  assert.equal(ok.status, 200);
  assert.equal(s.bold.links.get(linkOf(ok.body.payment.url)).total, 149800);
});

test('Checkout: opciones pendientes, fechas inválidas y datos faltantes', async () => {
  const s = await setup();
  const cases = [
    [[{ tourId: 'chiva', variantId: 'standard', people: 2, date: MON }], 'OPTION_UNAVAILABLE'],
    [[{ tourId: 'par', variantId: 'standard', people: 1, date: MON }], 'OPTION_UNAVAILABLE'],
    [[{ ...SHOP2, date: '2026-11-20' }], 'INVALID_DATE'],
    [[{ ...SHOP2, date: nextDay(0) }], 'UNAVAILABLE_DAY'],
    [[{ ...SHOP2, people: 5 }], 'GROUP_TOO_LARGE'],
    [[SHOP2, { ...NOCHE4, pickup: '' }], 'PICKUP_REQUIRED'],
    [[], 'CART_EMPTY']
  ];
  for (const [items, reason] of cases) {
    const res = await s.call('POST', '/api/checkout', checkoutBody(items));
    assert.equal(res.status, 422, reason);
    assert.equal(res.body.reason, reason);
  }
  const bad = await s.call('POST', '/api/checkout', checkoutBody([SHOP2, { ...NOCHE4, pickup: '' }]));
  assert.equal(bad.body.index, 1, 'indica qué servicio falla');
  assert.equal((await s.call('POST', '/api/checkout', checkoutBody([SHOP2, NOCHE4], { acceptPolicy: false }))).body.error, 'POLICY_NOT_ACCEPTED');
  assert.equal((await s.call('POST', '/api/checkout', checkoutBody([SHOP2, NOCHE4], { customer: { name: 'A', phone: '1' } }))).body.error, 'INVALID_CUSTOMER');
  assert.equal(s.bold.calls.create, 0);
});

test('Checkout: origen ajeno y pagos deshabilitados', async () => {
  const s = await setup();
  const res = await s.call('POST', '/api/checkout', checkoutBody([SHOP2, NOCHE4]), { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  const off = await setup({ paymentsEnabled: false });
  assert.equal((await off.call('POST', '/api/checkout', checkoutBody([SHOP2, NOCHE4]))).body.error, 'PAYMENTS_DISABLED');
});

test('Doble clic: solicitudes simultáneas con la misma llave crean una orden y un link', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const results = await Promise.all([1, 2, 3, 4].map(() => s.call('POST', '/api/checkout', body)));
  assert.ok(results.every(r => r.status === 200), JSON.stringify(results.map(r => r.body)));
  const ids = new Set(results.map(r => r.body.orderId));
  assert.equal(ids.size, 1);
  assert.equal(s.bold.calls.create, 1);
  const urls = new Set(results.filter(r => r.body.payment.state === 'redirect').map(r => r.body.payment.url));
  assert.ok(urls.size <= 1);
  const orders = (await s.db.query('SELECT COUNT(*) AS n FROM orders')).rows[0].n;
  assert.equal(orders, 1);
  // Reintento posterior: mismo link.
  const again = await s.call('POST', '/api/checkout', body);
  assert.equal(again.body.payment.url, [...urls][0] || again.body.payment.url);
  assert.equal(s.bold.calls.create, 1);
  // Misma llave con otro contenido.
  const conflict = await s.call('POST', '/api/checkout', { ...body, items: [SHOP2, { ...NOCHE4, people: 3 }] });
  assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
});

test('Resultado incierto al crear el link: el reintento crea uno nuevo sin duplicar links vigentes', async () => {
  const s = await setup();
  s.bold.failNext.push(new BoldError('BOLD_UNREACHABLE', { uncertain: true }));
  const body = checkoutBody([SHOP2, NOCHE4]);
  const first = await s.call('POST', '/api/checkout', body);
  assert.equal(first.status, 503);
  assert.equal(first.body.error, 'PAYMENT_LINK_UNCERTAIN');
  const second = await s.call('POST', '/api/checkout', body);
  assert.equal(second.status, 200);
  assert.equal(second.body.payment.state, 'redirect');
  const attempts = (await s.db.query('SELECT status, reference FROM payment_attempts ORDER BY seq')).rows;
  assert.deepEqual(attempts.map(a => a.status), ['uncertain', 'active']);
  assert.notEqual(attempts[0].reference, attempts[1].reference);
  // Error definitivo (4xx) de Bold.
  const s2 = await setup();
  s2.bold.failNext.push(new BoldError('BOLD_HTTP_400', { status: 400 }));
  const failed = await s2.call('POST', '/api/checkout', checkoutBody([SHOP2, NOCHE4]));
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, 'PAYMENT_LINK_FAILED');
});

test('Link vencido: se consulta Bold antes de crear uno nuevo', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const first = await s.call('POST', '/api/checkout', body);
  const link1 = linkOf(first.body.payment.url);
  s.clock.t += 29 * 60000; // quedan menos de 3 minutos
  s.bold.links.get(link1).status = 'EXPIRED';
  const second = await s.call('POST', '/api/order', { action: 'pay', id: first.body.orderId }, { authorization: 'Bearer ' + body.accessToken });
  assert.equal(second.body.payment.state, 'redirect');
  assert.notEqual(linkOf(second.body.payment.url), link1);
  // Si Bold indica que el pago está en proceso (PSE), no se crea otro link.
  const s2 = await setup();
  const b2 = checkoutBody([SHOP2, NOCHE4]);
  const r2 = await s2.call('POST', '/api/checkout', b2);
  s2.clock.t += 29 * 60000;
  s2.bold.links.get(linkOf(r2.body.payment.url)).status = 'PROCESSING';
  const p2 = await s2.call('POST', '/api/order', { action: 'pay', id: r2.body.orderId }, { authorization: 'Bearer ' + b2.accessToken });
  assert.equal(p2.body.payment.state, 'processing');
  assert.equal(s2.bold.calls.create, 1);
  assert.equal((await orderGet(s2, r2.body.orderId, b2.accessToken)).body.status, 'payment_processing');
});

test('Webhook aprobado (pruebas): se confirma con la API de Bold; duplicados y tardíos', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const link = linkOf(res.body.payment.url);
  const raw = s.bold.webhookFor(link, 'SALE_APPROVED');
  const first = await webhook(s, raw);
  assert.equal(first.status, 200);
  assert.equal(first.body.outcome, 'paid_confirmed');
  const dup = await webhook(s, raw);
  assert.equal(dup.body.duplicate, true);
  const order = await orderGet(s, res.body.orderId, body.accessToken);
  assert.equal(order.body.status, 'paid_pending_review');
  assert.equal(order.body.depositStatus, 'paid');
  // Rechazo tardío no revierte un pago aprobado.
  const late = s.bold.webhookFor(link, 'SALE_REJECTED');
  await webhook(s, late);
  assert.equal((await orderGet(s, res.body.orderId, body.accessToken)).body.depositStatus, 'paid');
  const audits = (await s.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action='deposit_paid'")).rows[0].n;
  assert.equal(audits, 1);
});

test('Webhook en pruebas no acredita si la API de Bold no confirma el pago', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const link = linkOf(res.body.payment.url);
  const raw = s.bold.webhookFor(link, 'SALE_APPROVED');
  s.bold.links.get(link).status = 'ACTIVE'; // la API dice que no está pagado (firma vacía falsificable)
  const r = await webhook(s, raw);
  assert.equal(r.body.outcome, 'unconfirmed');
  assert.equal((await orderGet(s, res.body.orderId, body.accessToken)).body.depositStatus, 'pending');
});

test('Webhook producción: firma, comercio, importe y moneda', async () => {
  const s = await setup({ boldEnv: 'production', webhookSecret: 'llave-secreta', merchantId: 'MERCHANT1', policyVersion: 'v1' });
  const body = checkoutBody([SHOP2, NOCHE4], { policyVersion: 'v1' });
  const res = await s.call('POST', '/api/checkout', body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const link = linkOf(res.body.payment.url);
  const ref = s.bold.links.get(link).reference;
  const approved = s.bold.webhookFor(link, 'SALE_APPROVED', { merchantId: 'MERCHANT1' });

  assert.equal((await webhook(s, approved, 'otra')).status, 401, 'firma inválida');
  assert.equal((await s.call('POST', '/api/bold-webhook', approved)).status, 401, 'sin firma');
  assert.equal((await webhook(s, s.bold.webhookFor(link, 'SALE_APPROVED', { merchantId: 'OTRO' }), 'llave-secreta')).body.outcome, 'merchant_mismatch');
  assert.equal((await webhook(s, s.bold.webhookFor(link, 'SALE_APPROVED', { merchantId: 'MERCHANT1', total: 1000 }), 'llave-secreta')).body.outcome, 'amount_mismatch');
  assert.equal((await webhook(s, s.bold.webhookFor(link, 'SALE_APPROVED', { merchantId: 'MERCHANT1', currency: 'USD' }), 'llave-secreta')).body.outcome, 'amount_mismatch');
  assert.equal((await orderGet(s, res.body.orderId, body.accessToken)).body.depositStatus, 'pending');

  // Referencia como LNK_ (según la documentación del webhook) o como la referencia propia.
  const byLink = s.bold.webhookFor(link, 'SALE_APPROVED', { merchantId: 'MERCHANT1', reference: link });
  assert.equal((await webhook(s, byLink, 'llave-secreta')).body.outcome, 'paid');
  assert.equal((await webhook(s, approved, 'llave-secreta')).body.outcome, 'already_paid');
  const unknown = s.bold.webhookFor(link, 'SALE_APPROVED', { merchantId: 'MERCHANT1', reference: 'OTRA-REF' });
  assert.equal((await webhook(s, unknown, 'llave-secreta')).body.outcome, 'unmatched');
  const order = await orderGet(s, res.body.orderId, body.accessToken);
  assert.equal(order.body.status, 'paid_pending_review');
  assert.ok(ref);
  // Anulación aprobada.
  const voided = s.bold.webhookFor(link, 'VOID_APPROVED', { merchantId: 'MERCHANT1' });
  assert.equal((await webhook(s, voided, 'llave-secreta')).body.outcome, 'voided');
  assert.equal((await orderGet(s, res.body.orderId, body.accessToken)).body.status, 'voided');
});

test('Pago rechazado y pago en proceso consultados desde la página de la orden', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const link = linkOf(res.body.payment.url);
  s.bold.links.get(link).status = 'REJECTED';
  s.clock.t += 20000;
  const rejected = await orderGet(s, res.body.orderId, body.accessToken);
  assert.equal(rejected.body.status, 'awaiting_payment');
  assert.equal(rejected.body.canPay, true);
  const retry = await s.call('POST', '/api/order', { action: 'pay', id: res.body.orderId }, { authorization: 'Bearer ' + body.accessToken });
  assert.notEqual(linkOf(retry.body.payment.url), link, 'nuevo link tras el rechazo');
  const link2 = linkOf(retry.body.payment.url);
  s.bold.links.get(link2).status = 'PROCESSING';
  s.clock.t += 20000;
  assert.equal((await orderGet(s, res.body.orderId, body.accessToken)).body.status, 'payment_processing');
  s.bold.links.get(link2).status = 'PAID';
  s.clock.t += 20000;
  assert.equal((await orderGet(s, res.body.orderId, body.accessToken)).body.status, 'paid_pending_review');
});

test('Pago tardío de un link reemplazado se detecta como pago duplicado', async () => {
  const s = await setup({ boldEnv: 'production', webhookSecret: 'k', merchantId: 'M', policyVersion: 'v1' });
  const body = checkoutBody([SHOP2, NOCHE4], { policyVersion: 'v1' });
  const first = await s.call('POST', '/api/checkout', body);
  const link1 = linkOf(first.body.payment.url);
  s.clock.t += 31 * 60000;
  s.bold.links.get(link1).status = 'EXPIRED';
  const second = await s.call('POST', '/api/order', { action: 'pay', id: first.body.orderId }, { authorization: 'Bearer ' + body.accessToken });
  const link2 = linkOf(second.body.payment.url);
  assert.equal((await webhook(s, s.bold.webhookFor(link2, 'SALE_APPROVED', { merchantId: 'M' }), 'k')).body.outcome, 'paid');
  assert.equal((await webhook(s, s.bold.webhookFor(link1, 'SALE_APPROVED', { merchantId: 'M' }), 'k')).body.outcome, 'duplicate');
  const flags = (await s.db.query('SELECT flags FROM orders')).rows[0].flags;
  assert.match(flags, /duplicate_payment/);
});

test('Acceso privado a órdenes', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  assert.equal((await orderGet(s, res.body.orderId, token())).status, 404, 'token de otra persona');
  assert.equal((await s.call('GET', '/api/order?id=' + res.body.orderId)).status, 404, 'sin token');
  assert.equal((await orderGet(s, '00000000-0000-0000-0000-000000000000', body.accessToken)).status, 404);
  const ok = await orderGet(s, res.body.orderId, body.accessToken);
  assert.ok(!('customerPhone' in ok.body), 'la vista del cliente no expone el teléfono');
  assert.ok(!JSON.stringify(ok.body).includes('token'), 'no expone hashes');
});

async function login(s, user) {
  const res = await s.call('POST', '/api/admin/login', { user, password: PASSWORD });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return (method, path, body) => s.call(method, path, body, { cookie });
}

test('Operación: login, permisos y sesión', async () => {
  const s = await setup();
  assert.equal((await s.call('GET', '/api/admin/orders')).status, 401);
  assert.equal((await s.call('GET', '/api/admin/orders', undefined, { cookie: 'mt_ops=abc.def' })).status, 401);
  assert.equal((await s.call('POST', '/api/admin/login', { user: 'ops', password: 'incorrecta-123' })).status, 401);
  assert.equal((await s.call('POST', '/api/admin/login', { user: 'nadie', password: PASSWORD })).status, 401);
  const viewer = await login(s, 'ver');
  assert.equal((await viewer('GET', '/api/admin/orders')).status, 200);
  const order = await s.call('POST', '/api/checkout', checkoutBody([SHOP2, NOCHE4]));
  const denied = await viewer('POST', '/api/admin/action', { orderId: order.body.orderId, action: 'add_note', note: 'hola', expectedVersion: 1 });
  assert.equal(denied.status, 403, 'solo lectura');
  // Sesión vencida.
  s.clock.t += 11 * 3600 * 1000;
  assert.equal((await viewer('GET', '/api/admin/orders')).status, 401);
  // Límite de intentos de login.
  const s2 = await setup();
  for (let i = 0; i < 10; i++) await s2.call('POST', '/api/admin/login', { user: 'ops', password: 'mala-clave-xx' });
  assert.equal((await s2.call('POST', '/api/admin/login', { user: 'ops', password: PASSWORD })).status, 429);
});

test('Operación: confirmar, ajustar, cancelar, saldo presencial y devoluciones con historial', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const ops = await login(s, 'ops');
  const id = res.body.orderId;
  let detail = (await ops('GET', '/api/admin/order?id=' + id)).body;
  const [shop, noche] = detail.items;
  const act = async (action, extra = {}) => ops('POST', '/api/admin/action', { orderId: id, action, expectedVersion: detail.version, ...extra });

  assert.equal((await act('confirm_item', { itemId: shop.id })).body.error, 'DEPOSIT_NOT_PAID', 'sin anticipo no se confirma');
  await webhook(s, s.bold.webhookFor(linkOf(res.body.payment.url), 'SALE_APPROVED'));
  detail = (await ops('GET', '/api/admin/order?id=' + id)).body;
  assert.equal(detail.depositStatus, 'paid');

  let r = await act('confirm_item', { itemId: shop.id, note: 'Confirmado con Julián' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // Versión desactualizada: otro operador ya cambió la orden.
  const stale = await act('adjust_item', { itemId: noche.id, note: 'Cambio de hora' });
  assert.equal(stale.body.error, 'VERSION_CONFLICT');
  detail = r.body;
  r = await act('adjust_item', { itemId: noche.id, note: 'Proveedor propone 7 pm' });
  detail = r.body;
  assert.equal(detail.status, 'adjustment');
  r = await act('cancel_item', { itemId: noche.id, note: 'Cliente no acepta horario' });
  detail = r.body;
  const cancelled = detail.items.find(i => i.id === noche.id);
  assert.equal(cancelled.bookingStatus, 'cancelled');
  assert.equal(cancelled.refundStatus, 'review', 'cancelar no marca la devolución como realizada');
  assert.equal(cancelled.refundAmount, 0);
  assert.equal(detail.status, 'confirmed');

  assert.equal((await act('record_balance', { itemId: noche.id, amount: 1000, method: 'cash' })).body.error, 'ITEM_CANCELLED');
  assert.equal((await act('record_balance', { itemId: shop.id, amount: 200000, method: 'cash' })).body.error, 'AMOUNT_EXCEEDS_PENDING');
  assert.equal((await act('record_balance', { itemId: shop.id, amount: 1000, method: 'bitcoin' })).body.error, 'INVALID_METHOD');
  r = await act('record_balance', { itemId: shop.id, amount: 100000, method: 'cash' });
  detail = r.body;
  assert.equal(detail.items.find(i => i.id === shop.id).balanceStatus, 'partial');
  r = await act('record_balance', { itemId: shop.id, amount: 80000, method: 'card_terminal' });
  detail = r.body;
  assert.equal(detail.items.find(i => i.id === shop.id).balanceStatus, 'collected');

  // Máximo devolvible: anticipo 40.000 + tasa 2.800.
  assert.equal((await act('record_refund', { itemId: noche.id, amount: 42801, method: 'transfer', note: 'x123' })).body.error, 'AMOUNT_EXCEEDS_PENDING');
  r = await act('record_refund', { itemId: noche.id, amount: 40000, method: 'transfer', note: 'Transferencia 123' });
  detail = r.body;
  assert.equal(detail.items.find(i => i.id === noche.id).refundStatus, 'refunded');
  r = await act('record_refund', { itemId: noche.id, amount: 2800, method: 'transfer', note: 'Tasa de servicio' });
  detail = r.body;
  assert.equal(detail.items.find(i => i.id === noche.id).refundAmount, 42800);

  const actions = detail.log.filter(l => l.actor === 'ops').map(l => l.action);
  assert.deepEqual(actions, ['confirm_item', 'adjust_item', 'cancel_item', 'record_balance', 'record_balance', 'record_refund', 'record_refund']);
  assert.ok(detail.log.some(l => l.actor === 'bold:poll' || l.actor === 'bold:webhook'));
  assert.ok(detail.items[0].rate.catalogVersion, 'copia de la tarifa aplicada');
});

// Imagen mínima con cabecera JPEG (el servidor valida el contenido, no el nombre).
const JPEG = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(600)]).toString('base64');
const traveler = (s, id, tk, extra) => s.call('POST', '/api/traveler', { id, position: 0, name: 'Ana María Pérez', nationality: 'CO',
  birthDate: '1990-05-12', consent: true, photo: JPEG, ...extra }, { authorization: 'Bearer ' + tk });
const raw = (s, path, headers = {}) => s.app(new Request(ORIGIN + path, { headers }));

test('Viajeros: se piden después de pagar, con autorización y foto válida', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const id = res.body.orderId, tk = body.accessToken;
  assert.equal((await traveler(s, id, tk)).body.error, 'DEPOSIT_NOT_PAID', 'antes de pagar no se reciben datos');
  await webhook(s, s.bold.webhookFor(linkOf(res.body.payment.url), 'SALE_APPROVED'));

  let order = (await orderGet(s, id, tk)).body;
  assert.equal(order.travelers.required, 4, 'el servicio con más personas (Noche, 4)');
  assert.equal(order.travelers.complete, 0);

  assert.equal((await traveler(s, id, token())).status, 404, 'token de otra persona');
  assert.equal((await traveler(s, id, tk, { consent: false })).body.error, 'CONSENT_REQUIRED');
  assert.equal((await traveler(s, id, tk, { nationality: 'XX' })).body.field, 'nationality');
  assert.equal((await traveler(s, id, tk, { birthDate: '2030-01-01' })).body.field, 'birthDate');
  assert.equal((await traveler(s, id, tk, { position: 4 })).body.field, 'position');
  assert.equal((await traveler(s, id, tk, { photo: undefined })).body.error, 'PHOTO_REQUIRED');
  const fake = 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
  assert.equal((await traveler(s, id, tk, { photo: fake })).body.error, 'INVALID_PHOTO', 'el contenido debe ser una imagen');
  const big = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(2.6 * 1024 * 1024)]).toString('base64');
  assert.equal((await traveler(s, id, tk, { photo: big })).status, 413);

  const ok = await traveler(s, id, tk);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.complete, 1);
  // Actualizar sin volver a subir la foto conserva la anterior.
  const upd = await traveler(s, id, tk, { name: 'Ana María Pérez Gómez', photo: undefined });
  assert.equal(upd.body.list[0].name, 'Ana María Pérez Gómez');
  assert.equal(upd.body.list[0].hasPhoto, true);
  order = (await orderGet(s, id, tk)).body;
  assert.equal(order.travelers.complete, 1);
  assert.ok(!JSON.stringify(order).includes('base64'), 'la vista del cliente no devuelve fotos');
});

test('Operación: ve viajeros, abre pasaportes con registro y puede borrar las fotos', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const id = res.body.orderId;
  await webhook(s, s.bold.webhookFor(linkOf(res.body.payment.url), 'SALE_APPROVED'));
  await traveler(s, id, body.accessToken);

  const ops = await login(s, 'ops');
  const list = (await ops('GET', '/api/admin/orders?filter=all')).body.orders;
  assert.deepEqual(list[0].travelers, { required: 4, complete: 1 });
  let detail = (await ops('GET', '/api/admin/order?id=' + id)).body;
  assert.equal(detail.travelers.list[0].nationality, 'CO');
  assert.equal(detail.serviceFee, 9800);

  const opsCookie = (await s.call('POST', '/api/admin/login', { user: 'ops', password: PASSWORD })).headers.get('set-cookie').split(';')[0];
  const verCookie = (await s.call('POST', '/api/admin/login', { user: 'ver', password: PASSWORD })).headers.get('set-cookie').split(';')[0];
  assert.equal((await raw(s, `/api/admin/passport?order=${id}&n=0`)).status, 401, 'sin sesión');
  assert.equal((await raw(s, `/api/admin/passport?order=${id}&n=0`, { cookie: verCookie })).status, 403, 'solo lectura no ve pasaportes');
  const photo = await raw(s, `/api/admin/passport?order=${id}&n=0`, { cookie: opsCookie });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.equal(photo.headers.get('cache-control'), 'no-store');
  const bytes = Buffer.from(await photo.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.equal((await raw(s, `/api/admin/passport?order=${id}&n=1`, { cookie: opsCookie })).status, 404);

  detail = (await ops('GET', '/api/admin/order?id=' + id)).body;
  const viewed = detail.log.filter(l => l.action === 'passport_viewed');
  assert.equal(viewed.length, 1);
  assert.equal(viewed[0].actor, 'ops');
  assert.ok(!JSON.stringify(detail.log).includes('Ana'), 'el historial no guarda datos personales del viajero');

  const purged = (await ops('POST', '/api/admin/action', { orderId: id, action: 'purge_passports', expectedVersion: detail.version, note: 'Servicio prestado' })).body;
  assert.equal(purged.travelers.list[0].hasPhoto, false);
  assert.equal(purged.travelers.list[0].name, 'Ana María Pérez');
  assert.equal((await raw(s, `/api/admin/passport?order=${id}&n=0`, { cookie: opsCookie })).status, 404);
});

test('PDF de la reserva: solo con el token y con el anticipo pagado', async () => {
  const s = await setup();
  const body = checkoutBody([SHOP2, NOCHE4]);
  const res = await s.call('POST', '/api/checkout', body);
  const id = res.body.orderId, auth = { authorization: 'Bearer ' + body.accessToken };
  assert.equal((await raw(s, '/api/order-pdf?id=' + id, auth)).status, 409, 'sin pago no hay comprobante');
  await webhook(s, s.bold.webhookFor(linkOf(res.body.payment.url), 'SALE_APPROVED'));
  assert.equal((await raw(s, '/api/order-pdf?id=' + id, { authorization: 'Bearer ' + token() })).status, 404);
  await traveler(s, id, body.accessToken, { name: 'Zoë Ñúñez 李' });
  for (const lang of ['es', 'en']) {
    const pdf = await raw(s, `/api/order-pdf?id=${id}&lang=${lang}`, auth);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('content-disposition'), /attachment; filename="Medallo-Tour-MT\d{6}-[A-Z2-9]{6}\.pdf"/);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    assert.ok(bytes.length > 2000);
  }
});
