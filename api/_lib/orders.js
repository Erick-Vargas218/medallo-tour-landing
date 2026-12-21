// Lógica de órdenes, pagos de anticipos y operación.
//
// Estados separados:
//  - Anticipo (orders.deposit_status): pending | processing | paid | voided
//  - Reserva por servicio (order_items.booking_status): pending_review | confirmed | adjustment | cancelled
//  - Saldo presencial (order_items.balance_status): pending | partial | collected | not_applicable
//  - Devolución (order_items.refund_status): none | review | partial | refunded | not_refunded
//  - Intento de pago (payment_attempts.status): creating | active | processing | paid |
//    rejected | cancelled | expired | superseded | failed | uncertain
//
// Un pago solo se acredita por el webhook firmado de Bold o por una consulta
// del servidor a la API de Bold. La redirección del navegador no acredita nada.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { quoteCart, validateItem, CatalogError } from '../../js/catalog.js';
import { HttpError } from './http.js';
import { BoldError, validSignature } from './bold.js';
import { tokenHash, tokenMatches, TOKEN_RE } from './auth.js';
import { isUniqueViolation, toBuffer } from './db.js';
import { isCountry } from '../../js/countries.js';

const OPEN = ['creating', 'active', 'processing'];
const CREATING_GRACE_MS = 30000;
const EXPIRY_MARGIN_MS = 3 * 60000;
const SYNC_INTERVAL_MS = 15000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ITEM_FIELDS = ['tourId', 'variantId', 'people', 'date', 'time', 'pickup', 'flight', 'notes', 'ageConfirmed'];

const sha256 = text => createHash('sha256').update(text).digest('hex');

function orderReference(now) {
  const d = new Date(now - 5 * 3600 * 1000).toISOString();
  const bytes = randomBytes(6);
  let suffix = '';
  for (const b of bytes) suffix += ALPHABET[b % ALPHABET.length];
  return `MT${d.slice(2, 4)}${d.slice(5, 7)}${d.slice(8, 10)}-${suffix}`;
}

const parseFlags = flags => String(flags || '').split(',').filter(Boolean);
const withFlag = (flags, flag) => [...new Set([...parseFlags(flags), flag])].join(',');

function cleanName(value) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (text.length < 2 || text.length > 80) throw new HttpError(422, 'INVALID_CUSTOMER', { field: 'name' });
  return text;
}
function cleanPhone(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^\+?[\d\s().-]{7,24}$/.test(raw)) throw new HttpError(422, 'INVALID_CUSTOMER', { field: 'phone' });
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) throw new HttpError(422, 'INVALID_CUSTOMER', { field: 'phone' });
  return (raw.startsWith('+') ? '+' : '') + digits;
}

function pickItem(item) {
  const out = {};
  if (item && typeof item === 'object') for (const key of ITEM_FIELDS) if (key in item) out[key] = item[key];
  return out;
}

// Recalcula el carrito en el servidor e informa cuál servicio falla.
function serverQuote(rawItems, now) {
  if (!Array.isArray(rawItems)) throw new HttpError(422, 'INVALID_ITEM', { reason: 'CART_EMPTY' });
  const items = rawItems.map(pickItem);
  try { return quoteCart(items, new Date(now)); }
  catch (error) {
    if (!(error instanceof CatalogError)) throw error;
    let index = -1;
    items.some((item, i) => { try { validateItem(item, new Date(now)); return false; } catch { index = i; return true; } });
    throw new HttpError(422, 'INVALID_ITEM', { reason: error.code, field: error.field || null, index });
  }
}

// Identificador ordenable: conserva el orden de acciones registradas en el mismo milisegundo.
const auditId = now => String(now).padStart(15, '0') + '-' + process.hrtime.bigint().toString().padStart(20, '0') + '-' + randomBytes(4).toString('hex');

async function audit(q, now, orderId, actor, action, details = {}, itemId = null) {
  await q.query('INSERT INTO audit_log (id, order_id, item_id, actor, action, details, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [auditId(now), orderId, itemId, actor, action, JSON.stringify(details), now]);
}

async function recordEvent(db, now, e) {
  await db.query(`INSERT INTO payment_events (id, order_id, attempt_id, bold_payment_id, event_type, source, outcome, amount, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
  [e.id || randomUUID(), e.orderId || null, e.attemptId || null, e.paymentId || null, e.type, e.source, e.outcome, e.amount ?? null, now]);
}

const getOrder = async (db, id) => (await db.query('SELECT * FROM orders WHERE id=$1', [id])).rows[0] || null;
const getItems = async (db, id) => (await db.query('SELECT * FROM order_items WHERE order_id=$1 ORDER BY position', [id])).rows;
const getAttempts = async (db, id) => (await db.query('SELECT * FROM payment_attempts WHERE order_id=$1 ORDER BY seq', [id])).rows;
const getAttempt = async (db, id) => (await db.query('SELECT * FROM payment_attempts WHERE id=$1', [id])).rows[0] || null;
const openAttempt = async (db, orderId) => (await db.query(
  "SELECT * FROM payment_attempts WHERE order_id=$1 AND status IN ('creating','active','processing') ORDER BY seq DESC", [orderId])).rows[0] || null;

export async function rateLimit(db, bucket, limit, windowMs, now) {
  const { rows } = await db.query(`INSERT INTO rate_limits (bucket, counter, expires_at) VALUES ($1, 1, $2)
    ON CONFLICT (bucket) DO UPDATE SET
      counter = CASE WHEN rate_limits.expires_at < $3 THEN 1 ELSE rate_limits.counter + 1 END,
      expires_at = CASE WHEN rate_limits.expires_at < $3 THEN $2 ELSE rate_limits.expires_at END
    RETURNING counter`, [bucket, now + windowMs, now]);
  if (Math.random() < 0.02) await db.query('DELETE FROM rate_limits WHERE expires_at < $1', [now]);
  if (rows[0].counter > limit) throw new HttpError(429, 'TOO_MANY_REQUESTS');
}

/* ------------------------------------------------------------------ */
/* Checkout                                                            */
/* ------------------------------------------------------------------ */

export async function createCheckout(ctx, input, origin) {
  const { db, config } = ctx;
  const now = ctx.now();
  if (!config.paymentsEnabled) throw new HttpError(503, 'PAYMENTS_DISABLED');
  const key = input.idempotencyKey;
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) throw new HttpError(422, 'INVALID_IDEMPOTENCY_KEY');
  if (!TOKEN_RE.test(input.accessToken || '')) throw new HttpError(422, 'INVALID_ACCESS_TOKEN');
  if (input.acceptPolicy !== true) throw new HttpError(422, 'POLICY_NOT_ACCEPTED');
  if (input.policyVersion !== config.policyVersion) throw new HttpError(409, 'POLICY_CHANGED', { policyVersion: config.policyVersion });
  const lang = input.lang === 'en' ? 'en' : 'es';
  const customer = { name: cleanName(input.customer?.name), phone: cleanPhone(input.customer?.phone) };
  const quote = serverQuote(input.items, now);

  // El navegador envía el total que mostró. Si no coincide con el cálculo del
  // servidor, no se cobra: se devuelve la cotización vigente.
  const expected = input.expected || {};
  if (expected.total !== quote.total || expected.deposit !== quote.deposit || expected.charge !== quote.charge) {
    throw new HttpError(409, 'PRICE_CHANGED', { quote: { total: quote.total, deposit: quote.deposit, serviceFee: quote.serviceFee, charge: quote.charge, balance: quote.balance } });
  }

  const tHash = tokenHash(input.accessToken);
  const requestHash = sha256(JSON.stringify({
    items: quote.items.map(i => [i.tourId, i.variantId, i.people, i.date, i.time, i.pickup, i.flight, i.notes]),
    customer, lang, tHash, env: config.boldEnv
  }));

  let order = (await db.query('SELECT * FROM orders WHERE idempotency_key=$1', [key])).rows[0];
  if (!order) {
    const id = randomUUID();
    try {
      await db.transaction(async q => {
        await q.query(`INSERT INTO orders (id, reference, idempotency_key, request_hash, token_hash, env, lang, customer_name, customer_phone,
          policy_version, catalog_version, total, deposit, balance, service_fee, currency, deposit_status, created_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$16,'COP','pending',$15,$15)`,
        [id, orderReference(now), key, requestHash, tHash, config.boldEnv, lang, customer.name, customer.phone,
          config.policyVersion, quote.catalogVersion, quote.total, quote.deposit, quote.balance, now, quote.serviceFee]);
        for (const [position, item] of quote.items.entries()) {
          await q.query(`INSERT INTO order_items (id, order_id, position, tour_id, variant_id, people, service_date, service_time, pickup, flight,
            notes, rate, total, deposit, balance, service_fee, booking_status, balance_status, refund_status, updated_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$17,'pending_review','pending','none',$16)`,
          [randomUUID(), id, position, item.tourId, item.variantId, item.people, item.date, item.time, item.pickup, item.flight,
            item.notes, JSON.stringify(item.rate), item.total, item.deposit, item.balance, now, item.serviceFee]);
        }
        await audit(q, now, id, 'cliente', 'order_created', { total: quote.total, deposit: quote.deposit, serviceFee: quote.serviceFee, items: quote.items.length });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    order = (await db.query('SELECT * FROM orders WHERE idempotency_key=$1', [key])).rows[0];
    if (!order) throw new HttpError(503, 'ORDER_NOT_CREATED');
  }
  if (order.request_hash !== requestHash) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');

  const payment = await ensurePayment(ctx, order.id, origin);
  return { orderId: order.id, reference: order.reference, payment };
}

// Devuelve el link vigente o crea uno nuevo, sin dejar dos links pagables a la vez.
export async function ensurePayment(ctx, orderId, origin) {
  const { db } = ctx;
  for (let round = 0; round < 3; round++) {
    const now = ctx.now();
    const order = await getOrder(db, orderId);
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND');
    if (order.env !== ctx.config.boldEnv) throw new HttpError(409, 'ENVIRONMENT_MISMATCH');
    if (order.deposit_status === 'paid' || order.deposit_status === 'voided') return { state: order.deposit_status };
    const open = await openAttempt(db, orderId);
    if (!open) return createAttempt(ctx, order, origin);

    if (open.status === 'creating') {
      if (now - open.created_at < CREATING_GRACE_MS) return { state: 'in_progress' };
      // La creación quedó sin respuesta. Ese link (si existe) nunca llegó al cliente.
      await db.query("UPDATE payment_attempts SET status='uncertain', last_result='CREATION_TIMEOUT', updated_at=$2 WHERE id=$1 AND status='creating'", [open.id, now]);
      continue;
    }
    if (open.status === 'active' && open.checkout_url && open.expires_at - now > EXPIRY_MARGIN_MS) {
      return { state: 'redirect', url: open.checkout_url, expiresAt: open.expires_at };
    }
    try { await syncAttempt(ctx, open, 'poll'); }
    catch (error) {
      if (open.status === 'processing') return { state: 'processing' };
      if (open.status === 'active' && open.expires_at > now) return { state: 'redirect', url: open.checkout_url, expiresAt: open.expires_at };
      throw new HttpError(503, 'PAYMENT_STATUS_UNKNOWN');
    }
    const fresh = await getAttempt(db, open.id);
    const after = await getOrder(db, orderId);
    if (after.deposit_status === 'paid') return { state: 'paid' };
    if (fresh.status === 'processing') return { state: 'processing' };
    if (fresh.status === 'active') {
      if (fresh.expires_at - now > EXPIRY_MARGIN_MS) return { state: 'redirect', url: fresh.checkout_url, expiresAt: fresh.expires_at };
      await db.query("UPDATE payment_attempts SET status='superseded', updated_at=$2 WHERE id=$1 AND status='active'", [fresh.id, now]);
    }
  }
  return { state: 'in_progress' };
}

async function createAttempt(ctx, order, origin) {
  const { db, config, bold } = ctx;
  const now = ctx.now();
  const { rows } = await db.query('SELECT COALESCE(MAX(seq), 0) AS s FROM payment_attempts WHERE order_id=$1', [order.id]);
  const seq = Number(rows[0].s) + 1;
  const attempt = { id: randomUUID(), reference: `${order.reference}-${seq}`, expiresAt: now + config.linkMinutes * 60000 };
  // Se cobra el anticipo más la tasa de servicio.
  const amount = order.deposit + (order.service_fee || 0);
  try {
    await db.query(`INSERT INTO payment_attempts (id, order_id, seq, reference, env, amount, status, expires_at, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,'creating',$7,$8,$8)`,
    [attempt.id, order.id, seq, attempt.reference, order.env, amount, attempt.expiresAt, now]);
  } catch (error) {
    if (isUniqueViolation(error)) return { state: 'in_progress' };
    throw error;
  }
  let link;
  try {
    link = await bold.createLink({
      amount,
      reference: attempt.reference,
      description: `Anticipo Medallo Tour ${order.reference}`,
      expiresAt: attempt.expiresAt,
      callbackUrl: `${origin}/pedido.html?pedido=${order.id}`
    });
  } catch (error) {
    const uncertain = !(error instanceof BoldError) || error.uncertain;
    await db.query('UPDATE payment_attempts SET status=$2, last_result=$3, updated_at=$4 WHERE id=$1 AND status=$5',
      [attempt.id, uncertain ? 'uncertain' : 'failed', String(error.code || 'ERROR').slice(0, 60), ctx.now(), 'creating']);
    console.error('Bold link creation failed:', error.code || error.name, uncertain ? '(uncertain)' : '(definitive)');
    throw new HttpError(uncertain ? 503 : 502, uncertain ? 'PAYMENT_LINK_UNCERTAIN' : 'PAYMENT_LINK_FAILED');
  }
  const upd = await db.query("UPDATE payment_attempts SET status='active', bold_link=$2, checkout_url=$3, updated_at=$4 WHERE id=$1 AND status='creating'",
    [attempt.id, link.linkId, link.url, ctx.now()]);
  if (upd.rowCount !== 1) return { state: 'in_progress' };
  return { state: 'redirect', url: link.url, expiresAt: attempt.expiresAt };
}

/* ------------------------------------------------------------------ */
/* Conciliación con Bold                                               */
/* ------------------------------------------------------------------ */

async function flagOrder(db, now, orderId, flag, actor, details) {
  await db.transaction(async q => {
    const order = (await q.query('SELECT flags FROM orders WHERE id=$1', [orderId])).rows[0];
    if (!order) return;
    await q.query('UPDATE orders SET flags=$2, version=version+1, updated_at=$3 WHERE id=$1', [orderId, withFlag(order.flags, flag), now]);
    await audit(q, now, orderId, actor, 'flag_' + flag, details);
  });
}

// Acredita un anticipo. Idempotente; detecta un segundo pago de la misma orden.
export async function markPaid(ctx, attempt, { paymentId = null, source }) {
  const now = ctx.now();
  const actor = 'bold:' + source;
  return ctx.db.transaction(async q => {
    await q.query("UPDATE payment_attempts SET status='paid', bold_payment_id=COALESCE($2, bold_payment_id), last_synced_at=$3, updated_at=$3 WHERE id=$1",
      [attempt.id, paymentId, now]);
    const won = await q.query("UPDATE orders SET deposit_status='paid', paid_attempt_id=$2, paid_at=$3, updated_at=$3, version=version+1 WHERE id=$1 AND paid_attempt_id IS NULL",
      [attempt.order_id, attempt.id, now]);
    if (won.rowCount === 1) {
      await q.query("UPDATE payment_attempts SET status='superseded', updated_at=$3 WHERE order_id=$1 AND id<>$2 AND status IN ('creating','active','processing')",
        [attempt.order_id, attempt.id, now]);
      await audit(q, now, attempt.order_id, actor, 'deposit_paid', { attempt: attempt.reference, paymentId, amount: attempt.amount });
      return 'paid';
    }
    const order = (await q.query('SELECT paid_attempt_id, flags FROM orders WHERE id=$1', [attempt.order_id])).rows[0];
    if (order.paid_attempt_id === attempt.id) return 'already_paid';
    const already = (await q.query("SELECT 1 AS x FROM audit_log WHERE order_id=$1 AND action='duplicate_payment' AND details LIKE $2",
      [attempt.order_id, '%"' + attempt.reference + '"%'])).rows.length > 0;
    if (!already) {
      await q.query('UPDATE orders SET flags=$2, version=version+1, updated_at=$3 WHERE id=$1', [attempt.order_id, withFlag(order.flags, 'duplicate_payment'), now]);
      await audit(q, now, attempt.order_id, actor, 'duplicate_payment', { attempt: attempt.reference, paymentId, amount: attempt.amount });
    }
    return 'duplicate';
  });
}

// Consulta el link en Bold y actualiza el intento. Lanza BoldError si Bold no responde.
export async function syncAttempt(ctx, attempt, source = 'poll', timeout) {
  if (!attempt.bold_link) return null;
  const { db } = ctx;
  const link = await ctx.bold.getLink(attempt.bold_link, timeout);
  const now = ctx.now();
  const mismatch =
    (link.total !== null && link.total !== attempt.amount) ? 'amount_mismatch' :
    (link.reference && link.reference !== attempt.reference && link.reference !== attempt.bold_link) ? 'reference_mismatch' :
    (link.isSandbox !== null && link.isSandbox !== (attempt.env === 'test')) ? 'environment_mismatch' : null;
  if (mismatch) {
    await recordEvent(db, now, { orderId: attempt.order_id, attemptId: attempt.id, type: 'LINK_STATUS', source, outcome: mismatch, amount: link.total });
    await flagOrder(db, now, attempt.order_id, 'payment_mismatch', 'bold:' + source, { attempt: attempt.reference, reason: mismatch });
    return { status: 'MISMATCH' };
  }
  if (link.status === 'PAID') {
    await markPaid(ctx, attempt, { paymentId: link.transactionId, source });
    return link;
  }
  const status = { ACTIVE: 'active', PROCESSING: 'processing', REJECTED: 'rejected', CANCELLED: 'cancelled', EXPIRED: 'expired' }[link.status];
  // Nunca se retrocede un intento pagado ni uno reemplazado.
  await db.query("UPDATE payment_attempts SET status=$2, last_synced_at=$3, updated_at=$3 WHERE id=$1 AND status IN ('active','processing')",
    [attempt.id, status, now]);
  await db.query('UPDATE payment_attempts SET last_synced_at=$2 WHERE id=$1', [attempt.id, now]);
  const processing = (await db.query("SELECT 1 AS x FROM payment_attempts WHERE order_id=$1 AND status='processing'", [attempt.order_id])).rows.length > 0;
  await db.query("UPDATE orders SET deposit_status=$2, updated_at=$3 WHERE id=$1 AND deposit_status IN ('pending','processing') AND deposit_status<>$2",
    [attempt.order_id, processing ? 'processing' : 'pending', now]);
  return link;
}

/* ------------------------------------------------------------------ */
/* Webhook                                                             */
/* ------------------------------------------------------------------ */

const EVENT_TYPES = ['SALE_APPROVED', 'SALE_REJECTED', 'VOID_APPROVED', 'VOID_REJECTED'];

export async function handleWebhook(ctx, raw, signature) {
  const { db, config } = ctx;
  if (!validSignature(raw, signature, config.webhookSecret)) throw new HttpError(401, 'INVALID_SIGNATURE');
  let event;
  try { event = JSON.parse(raw); } catch { throw new HttpError(400, 'INVALID_JSON'); }
  const data = event && event.data;
  if (!event || typeof event.id !== 'string' || event.id.length > 100 || !EVENT_TYPES.includes(event.type) || !data || typeof data !== 'object') {
    throw new HttpError(400, 'INVALID_EVENT');
  }
  const now = ctx.now();
  const seen = (await db.query('SELECT outcome FROM payment_events WHERE id=$1', [event.id])).rows[0];
  if (seen) return { received: true, duplicate: true };

  const reference = data.metadata && typeof data.metadata.reference === 'string' ? data.metadata.reference : '';
  const paymentId = typeof data.payment_id === 'string' ? data.payment_id.slice(0, 100) : null;
  const amount = data.amount && Number.isFinite(data.amount.total) ? data.amount.total : null;
  const base = { id: event.id, type: event.type, source: 'webhook', paymentId, amount };

  const attempt = reference
    ? (await db.query('SELECT * FROM payment_attempts WHERE reference=$1 OR bold_link=$1', [reference])).rows[0]
    : null;
  const done = async outcome => { await recordEvent(db, now, { ...base, orderId: attempt?.order_id, attemptId: attempt?.id, outcome }); return { received: true, outcome }; };

  if (!attempt) return done('unmatched');
  if (attempt.env !== config.boldEnv) return done('environment_mismatch');
  if (config.merchantId && data.merchant_id !== config.merchantId) {
    await flagOrder(db, now, attempt.order_id, 'payment_mismatch', 'bold:webhook', { reason: 'merchant_mismatch', attempt: attempt.reference });
    return done('merchant_mismatch');
  }

  if (event.type === 'SALE_APPROVED') {
    const currency = data.amount && data.amount.currency;
    if (amount !== attempt.amount || (currency !== undefined && currency !== 'COP')) {
      await flagOrder(db, now, attempt.order_id, 'payment_mismatch', 'bold:webhook', { reason: 'amount_mismatch', attempt: attempt.reference, amount, currency });
      return done('amount_mismatch');
    }
    if (!config.webhookSecret) {
      // Pruebas: la firma usa una llave vacía (no autentica). Se confirma con la API de Bold.
      try {
        const link = await syncAttempt(ctx, attempt, 'webhook', 1500);
        return done(link && link.status === 'PAID' ? 'paid_confirmed' : 'unconfirmed');
      } catch { return done('unconfirmed'); }
    }
    return done(await markPaid(ctx, attempt, { paymentId, source: 'webhook' }));
  }

  if (event.type === 'VOID_APPROVED') {
    const voided = await db.transaction(async q => {
      const r = await q.query("UPDATE orders SET deposit_status='voided', version=version+1, updated_at=$3 WHERE id=$1 AND paid_attempt_id=$2 AND deposit_status='paid'",
        [attempt.order_id, attempt.id, now]);
      if (r.rowCount === 1) {
        const order = (await q.query('SELECT flags FROM orders WHERE id=$1', [attempt.order_id])).rows[0];
        await q.query('UPDATE orders SET flags=$2 WHERE id=$1', [attempt.order_id, withFlag(order.flags, 'deposit_voided')]);
        await audit(q, now, attempt.order_id, 'bold:webhook', 'deposit_voided', { attempt: attempt.reference, paymentId });
      }
      return r.rowCount === 1;
    });
    return done(voided ? 'voided' : 'void_ignored');
  }
  // SALE_REJECTED: el link de Bold sigue disponible para otro intento del cliente.
  if (event.type === 'SALE_REJECTED') {
    await db.query("UPDATE payment_attempts SET last_result='SALE_REJECTED', updated_at=$2 WHERE id=$1 AND status<>'paid'", [attempt.id, now]);
    return done('rejected');
  }
  return done('recorded');
}

/* ------------------------------------------------------------------ */
/* Vista del cliente                                                   */
/* ------------------------------------------------------------------ */

export function orderStatus(order, items) {
  if (order.deposit_status === 'voided') return 'voided';
  if (order.deposit_status !== 'paid') return order.deposit_status === 'processing' ? 'payment_processing' : 'awaiting_payment';
  const live = items.filter(i => i.booking_status !== 'cancelled');
  if (live.length === 0) return 'cancelled';
  if (live.some(i => i.booking_status === 'adjustment')) return 'adjustment';
  if (live.some(i => i.booking_status === 'pending_review')) return 'paid_pending_review';
  return 'confirmed';
}

function itemView(i) {
  const rate = JSON.parse(i.rate);
  return {
    id: i.id, tourId: i.tour_id, variantId: i.variant_id, tourName: rate.tourName, variantName: rate.variantName, mode: rate.mode,
    people: i.people, date: i.service_date, time: i.service_time, pickup: i.pickup, flight: i.flight, notes: i.notes,
    total: i.total, deposit: i.deposit, balance: i.balance, serviceFee: i.service_fee || 0,
    bookingStatus: i.booking_status, balanceStatus: i.balance_status, balanceCollected: i.balance_collected,
    refundStatus: i.refund_status, refundAmount: i.refund_amount
  };
}

export async function customerOrder(ctx, id, token) {
  const { db } = ctx;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'ORDER_NOT_FOUND');
  let order = await getOrder(db, id);
  // Misma respuesta para orden inexistente y token incorrecto.
  if (!order || !tokenMatches(token, order.token_hash)) throw new HttpError(404, 'ORDER_NOT_FOUND');
  if (order.deposit_status === 'pending' || order.deposit_status === 'processing') {
    const open = await openAttempt(db, id);
    if (open && open.bold_link && (!open.last_synced_at || ctx.now() - open.last_synced_at > SYNC_INTERVAL_MS)) {
      try { await syncAttempt(ctx, open, 'poll', 5000); } catch { /* se reintenta en la próxima consulta */ }
      order = await getOrder(db, id);
    }
  }
  const items = await getItems(db, id);
  const open = await openAttempt(db, id);
  const last = (await db.query('SELECT status, last_result FROM payment_attempts WHERE order_id=$1 ORDER BY seq DESC LIMIT 1', [id])).rows[0];
  // Resultado del último intento, para que el cliente pueda reintentar sin esperar.
  const lastPayment = !last || order.deposit_status !== 'pending' ? null
    : (last.status === 'rejected' || last.last_result === 'SALE_REJECTED') ? 'rejected'
      : ['expired', 'cancelled', 'superseded', 'failed', 'uncertain'].includes(last.status) ? 'closed' : 'open';
  return {
    id: order.id, reference: order.reference, createdAt: order.created_at, lang: order.lang, env: order.env,
    status: orderStatus(order, items), depositStatus: order.deposit_status,
    total: order.total, deposit: order.deposit, balance: order.balance, currency: order.currency,
    serviceFee: order.service_fee || 0, charge: order.deposit + (order.service_fee || 0),
    customerName: order.customer_name, policyVersion: order.policy_version,
    travelers: order.deposit_status === 'paid' ? travelerSummary(await travelerRows(db, id), items) : null,
    canPay: order.deposit_status === 'pending' && (!open || open.status !== 'creating'),
    lastPayment,
    items: items.map(itemView)
  };
}

export async function payExisting(ctx, id, token, origin) {
  const order = await getOrder(ctx.db, id);
  if (!order || !tokenMatches(token, order.token_hash)) throw new HttpError(404, 'ORDER_NOT_FOUND');
  if (!ctx.config.paymentsEnabled) throw new HttpError(503, 'PAYMENTS_DISABLED');
  return { orderId: id, reference: order.reference, payment: await ensurePayment(ctx, id, origin) };
}

/* ------------------------------------------------------------------ */
/* Viajeros (se completan después de pagar el anticipo)                */
/* ------------------------------------------------------------------ */

export const PHOTO_MAX_BYTES = Math.floor(2.5 * 1024 * 1024);

// Viajeros que necesita la orden: el servicio con más personas.
export const requiredTravelers = items => Math.max(0, ...items.filter(i => i.booking_status !== 'cancelled').map(i => i.people));

async function travelerRows(db, orderId) {
  return (await db.query(`SELECT id, position, full_name, nationality, birth_date, photo_mime, photo_size, consent_version, consent_at, updated_at
    FROM travelers WHERE order_id=$1 ORDER BY position`, [orderId])).rows;
}

export function travelerSummary(rows, items) {
  const required = requiredTravelers(items);
  return {
    required,
    complete: rows.filter(r => r.position < required && r.photo_size > 0).length,
    list: rows.map(r => ({ position: r.position, name: r.full_name, nationality: r.nationality, birthDate: r.birth_date,
      hasPhoto: r.photo_size > 0, updatedAt: r.updated_at }))
  };
}

function travelerName(value) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (text.length < 3 || text.length > 100) throw new HttpError(422, 'INVALID_TRAVELER', { field: 'name' });
  return text;
}

function birthDate(value, now) {
  const today = new Date(now - 5 * 3600 * 1000).toISOString().slice(0, 10);
  const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value && value >= '1900-01-01' && value <= today;
  if (!ok) throw new HttpError(422, 'INVALID_TRAVELER', { field: 'birthDate' });
  return value;
}

// Acepta una imagen JPG o PNG en data URL. El tipo se toma del contenido, no del nombre.
export function decodePhoto(value) {
  const m = typeof value === 'string' && value.match(/^data:image\/(?:jpeg|jpg|png);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) throw new HttpError(422, 'INVALID_PHOTO');
  const bytes = Buffer.from(m[1], 'base64');
  if (bytes.length > PHOTO_MAX_BYTES) throw new HttpError(413, 'PHOTO_TOO_LARGE');
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!jpeg && !png) throw new HttpError(422, 'INVALID_PHOTO');
  return { bytes, mime: jpeg ? 'image/jpeg' : 'image/png' };
}

export async function saveTraveler(ctx, id, token, input) {
  const { db, config } = ctx;
  const now = ctx.now();
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'ORDER_NOT_FOUND');
  const order = await getOrder(db, id);
  if (!order || !tokenMatches(token, order.token_hash)) throw new HttpError(404, 'ORDER_NOT_FOUND');
  if (order.deposit_status !== 'paid') throw new HttpError(409, 'DEPOSIT_NOT_PAID');
  const items = await getItems(db, id);
  const required = requiredTravelers(items);
  const position = input.position;
  if (!Number.isSafeInteger(position) || position < 0 || position >= required) throw new HttpError(422, 'INVALID_TRAVELER', { field: 'position' });
  if (input.consent !== true) throw new HttpError(422, 'CONSENT_REQUIRED');
  const name = travelerName(input.name);
  if (!isCountry(input.nationality)) throw new HttpError(422, 'INVALID_TRAVELER', { field: 'nationality' });
  const born = birthDate(input.birthDate, now);
  const photo = input.photo ? decodePhoto(input.photo) : null;

  await db.transaction(async q => {
    const existing = (await q.query('SELECT id, photo_size FROM travelers WHERE order_id=$1 AND position=$2', [id, position])).rows[0];
    if (!photo && !(existing && existing.photo_size > 0)) throw new HttpError(422, 'PHOTO_REQUIRED');
    if (existing) {
      await q.query(`UPDATE travelers SET full_name=$2, nationality=$3, birth_date=$4, consent_version=$5, consent_at=$6, updated_at=$6
        ${photo ? ', photo=$7, photo_mime=$8, photo_size=$9' : ''} WHERE id=$1`,
      [existing.id, name, input.nationality, born, config.policyVersion, now, ...(photo ? [photo.bytes, photo.mime, photo.bytes.length] : [])]);
    } else {
      await q.query(`INSERT INTO travelers (id, order_id, position, full_name, nationality, birth_date, photo_mime, photo, photo_size,
        consent_version, consent_at, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$11)`,
      [randomUUID(), id, position, name, input.nationality, born, photo.mime, photo.bytes, photo.bytes.length, config.policyVersion, now]);
    }
    // El historial no guarda datos personales del viajero.
    await audit(q, now, id, 'cliente', 'traveler_saved', { traveler: position + 1, photo: Boolean(photo) });
  });
  return travelerSummary(await travelerRows(db, id), items);
}

/* ------------------------------------------------------------------ */
/* Operación                                                           */
/* ------------------------------------------------------------------ */

export async function adminList(ctx, filter = 'all') {
  const { db } = ctx;
  const orders = (await db.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 300')).rows;
  if (orders.length === 0) return [];
  const params = orders.map((_, i) => '$' + (i + 1)).join(',');
  const items = (await db.query(`SELECT * FROM order_items WHERE order_id IN (${params}) ORDER BY position`, orders.map(o => o.id))).rows;
  const byOrder = new Map(orders.map(o => [o.id, []]));
  for (const item of items) byOrder.get(item.order_id).push(item);
  const done = new Map((await db.query(`SELECT order_id, position, photo_size FROM travelers WHERE order_id IN (${params})`, orders.map(o => o.id))).rows
    .reduce((acc, r) => { if (!acc.has(r.order_id)) acc.set(r.order_id, []); acc.get(r.order_id).push(r); return acc; }, new Map()));
  return orders.map(o => {
    const its = byOrder.get(o.id);
    return {
      id: o.id, reference: o.reference, createdAt: o.created_at, env: o.env, customerName: o.customer_name, customerPhone: o.customer_phone,
      status: orderStatus(o, its), depositStatus: o.deposit_status, flags: parseFlags(o.flags),
      total: o.total, deposit: o.deposit, balance: o.balance, serviceFee: o.service_fee || 0,
      travelers: (() => { const t = travelerSummary(done.get(o.id) || [], its); return { required: t.required, complete: t.complete }; })(),
      firstDate: its.map(i => i.service_date).sort()[0] || null,
      items: its.map(i => ({ tourId: i.tour_id, date: i.service_date, people: i.people, bookingStatus: i.booking_status, balanceStatus: i.balance_status, refundStatus: i.refund_status }))
    };
  }).filter(o => {
    if (filter === 'review') return o.status === 'paid_pending_review' || o.status === 'adjustment';
    if (filter === 'unpaid') return o.depositStatus === 'pending' || o.depositStatus === 'processing';
    if (filter === 'flags') return o.flags.length > 0 || o.items.some(i => i.refundStatus === 'review');
    if (filter === 'paid') return o.depositStatus === 'paid';
    return true;
  });
}

export async function adminOrder(ctx, id) {
  const { db } = ctx;
  const order = await getOrder(db, id);
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND');
  const items = await getItems(db, id);
  const attempts = await getAttempts(db, id);
  const events = (await db.query('SELECT * FROM payment_events WHERE order_id=$1 ORDER BY created_at', [id])).rows;
  const log = (await db.query('SELECT * FROM audit_log WHERE order_id=$1 ORDER BY created_at, id', [id])).rows;
  const travelers = travelerSummary(await travelerRows(db, id), items);
  return {
    id: order.id, reference: order.reference, version: order.version, env: order.env, lang: order.lang,
    createdAt: order.created_at, paidAt: order.paid_at, customerName: order.customer_name, customerPhone: order.customer_phone,
    policyVersion: order.policy_version, catalogVersion: order.catalog_version,
    status: orderStatus(order, items), depositStatus: order.deposit_status, flags: parseFlags(order.flags),
    total: order.total, deposit: order.deposit, balance: order.balance,
    serviceFee: order.service_fee || 0, charge: order.deposit + (order.service_fee || 0), travelers,
    items: items.map(i => ({ ...itemView(i), rate: JSON.parse(i.rate) })),
    attempts: attempts.map(a => ({ id: a.id, seq: a.seq, reference: a.reference, status: a.status, amount: a.amount, link: a.bold_link,
      paymentId: a.bold_payment_id, lastResult: a.last_result, expiresAt: a.expires_at, lastSyncedAt: a.last_synced_at, createdAt: a.created_at,
      paid: order.paid_attempt_id === a.id })),
    events: events.map(e => ({ id: e.id, type: e.event_type, source: e.source, outcome: e.outcome, amount: e.amount, paymentId: e.bold_payment_id, createdAt: e.created_at })),
    log: log.map(l => ({ actor: l.actor, action: l.action, itemId: l.item_id, details: JSON.parse(l.details), createdAt: l.created_at }))
  };
}

const ITEM_ACTIONS = ['confirm_item', 'adjust_item', 'cancel_item', 'record_balance', 'record_refund', 'decline_refund'];
const BALANCE_METHODS = ['cash', 'card_terminal'];
const REFUND_METHODS = ['bold', 'transfer', 'cash', 'other'];

function note(value, required) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  if (text.length > 500) throw new HttpError(422, 'NOTE_TOO_LONG');
  if (required && text.length < 3) throw new HttpError(422, 'NOTE_REQUIRED');
  return text;
}
function positiveAmount(value, max) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new HttpError(422, 'INVALID_AMOUNT');
  if (value > max) throw new HttpError(422, 'AMOUNT_EXCEEDS_PENDING', { max });
  return value;
}

export async function adminAction(ctx, user, input) {
  if (user.role !== 'operator') throw new HttpError(403, 'FORBIDDEN');
  const { db } = ctx;
  const action = input.action;
  if (action === 'sync_payment') return adminSync(ctx, user, input.orderId);
  if (![...ITEM_ACTIONS, 'add_note', 'purge_passports'].includes(action)) throw new HttpError(422, 'UNKNOWN_ACTION');
  if (!Number.isSafeInteger(input.expectedVersion)) throw new HttpError(422, 'VERSION_REQUIRED');
  const now = ctx.now();

  await db.transaction(async q => {
    // La actualización condicionada bloquea la orden y detecta cambios simultáneos.
    const bump = await q.query('UPDATE orders SET version=version+1, updated_at=$3 WHERE id=$1 AND version=$2', [input.orderId, input.expectedVersion, now]);
    if (bump.rowCount !== 1) {
      const exists = (await q.query('SELECT version FROM orders WHERE id=$1', [input.orderId])).rows[0];
      throw exists ? new HttpError(409, 'VERSION_CONFLICT', { version: exists.version }) : new HttpError(404, 'ORDER_NOT_FOUND');
    }
    const order = (await q.query('SELECT * FROM orders WHERE id=$1', [input.orderId])).rows[0];
    if (action === 'add_note') {
      await audit(q, now, order.id, user.name, 'note', { note: note(input.note, true) });
      return;
    }
    if (action === 'purge_passports') {
      // Borra las fotos (se conservan nombre, nacionalidad y fecha de nacimiento).
      const r = await q.query('UPDATE travelers SET photo=NULL, photo_mime=NULL, photo_size=0, updated_at=$2 WHERE order_id=$1 AND photo_size>0', [order.id, now]);
      await audit(q, now, order.id, user.name, 'passports_purged', { photos: r.rowCount, note: note(input.note, false) });
      return;
    }
    const item = (await q.query('SELECT * FROM order_items WHERE id=$1 AND order_id=$2', [input.itemId, order.id])).rows[0];
    if (!item) throw new HttpError(404, 'ITEM_NOT_FOUND');
    const paid = order.deposit_status === 'paid';
    const set = async (fields, details) => {
      const keys = Object.keys(fields);
      await q.query(`UPDATE order_items SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=$${keys.length + 2} WHERE id=$1`,
        [item.id, ...keys.map(k => fields[k]), now]);
      await audit(q, now, order.id, user.name, action, details, item.id);
    };

    switch (action) {
      case 'confirm_item': {
        if (!paid) throw new HttpError(409, 'DEPOSIT_NOT_PAID');
        if (!['pending_review', 'adjustment'].includes(item.booking_status)) throw new HttpError(409, 'INVALID_TRANSITION');
        return set({ booking_status: 'confirmed' }, { from: item.booking_status, to: 'confirmed', note: note(input.note, false) });
      }
      case 'adjust_item': {
        if (item.booking_status === 'cancelled') throw new HttpError(409, 'INVALID_TRANSITION');
        return set({ booking_status: 'adjustment' }, { from: item.booking_status, to: 'adjustment', note: note(input.note, true) });
      }
      case 'cancel_item': {
        if (item.booking_status === 'cancelled') throw new HttpError(409, 'INVALID_TRANSITION');
        // Cancelar no registra una devolución: solo la deja pendiente de decisión.
        const fields = { booking_status: 'cancelled' };
        if (paid && item.refund_status === 'none') fields.refund_status = 'review';
        if (item.balance_collected === 0) fields.balance_status = 'not_applicable';
        return set(fields, { from: item.booking_status, to: 'cancelled', note: note(input.note, true), refund: fields.refund_status || item.refund_status });
      }
      case 'record_balance': {
        if (!paid) throw new HttpError(409, 'DEPOSIT_NOT_PAID');
        if (item.booking_status === 'cancelled') throw new HttpError(409, 'ITEM_CANCELLED');
        if (!BALANCE_METHODS.includes(input.method)) throw new HttpError(422, 'INVALID_METHOD');
        const amount = positiveAmount(input.amount, item.balance - item.balance_collected);
        const collected = item.balance_collected + amount;
        return set({ balance_collected: collected, balance_status: collected === item.balance ? 'collected' : 'partial' },
          { amount, method: input.method, collected, balance: item.balance, note: note(input.note, false) });
      }
      case 'record_refund': {
        if (!paid && order.deposit_status !== 'voided') throw new HttpError(409, 'DEPOSIT_NOT_PAID');
        if (!REFUND_METHODS.includes(input.method)) throw new HttpError(422, 'INVALID_METHOD');
        // Se puede devolver hasta lo pagado por el servicio: anticipo + tasa de servicio.
        const amount = positiveAmount(input.amount, item.deposit + (item.service_fee || 0) - item.refund_amount);
        const refunded = item.refund_amount + amount;
        return set({ refund_amount: refunded, refund_status: refunded >= item.deposit ? 'refunded' : 'partial' },
          { amount, method: input.method, refunded, note: note(input.note, true) });
      }
      case 'decline_refund': {
        if (item.refund_status !== 'review') throw new HttpError(409, 'INVALID_TRANSITION');
        return set({ refund_status: 'not_refunded' }, { note: note(input.note, true) });
      }
    }
  });
  return adminOrder(ctx, input.orderId);
}

async function adminSync(ctx, user, orderId) {
  const { db } = ctx;
  const attempts = (await getAttempts(db, orderId)).filter(a => a.bold_link && ['active', 'processing', 'superseded', 'expired'].includes(a.status));
  const results = [];
  for (const attempt of attempts) {
    try { const link = await syncAttempt(ctx, attempt, 'admin'); results.push({ reference: attempt.reference, status: link && link.status }); }
    catch (error) { results.push({ reference: attempt.reference, error: error.code || 'ERROR' }); }
  }
  if (await getOrder(db, orderId)) {
    await db.transaction(q => audit(q, ctx.now(), orderId, user.name, 'payment_synced', { results }));
  }
  return adminOrder(ctx, orderId);
}

// Foto del pasaporte para operación. Solo operadores; cada consulta queda en el historial.
export async function adminPassport(ctx, user, orderId, position) {
  if (user.role !== 'operator') throw new HttpError(403, 'FORBIDDEN');
  const pos = Number(position);
  if (typeof orderId !== 'string' || !Number.isSafeInteger(pos)) throw new HttpError(404, 'NOT_FOUND');
  const row = (await ctx.db.query('SELECT photo, photo_mime FROM travelers WHERE order_id=$1 AND position=$2 AND photo_size>0', [orderId, pos])).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND');
  await ctx.db.transaction(q => audit(q, ctx.now(), orderId, user.name, 'passport_viewed', { traveler: pos + 1 }));
  return { mime: row.photo_mime, bytes: toBuffer(row.photo) };
}

// Datos del comprobante PDF. Solo para órdenes con anticipo pagado (o anulado).
export async function pdfData(ctx, id, token) {
  const view = await customerOrder(ctx, id, token);
  if (!['paid', 'voided'].includes(view.depositStatus)) throw new HttpError(409, 'DEPOSIT_NOT_PAID');
  const order = await getOrder(ctx.db, id);
  const paid = order.paid_attempt_id ? await getAttempt(ctx.db, order.paid_attempt_id) : null;
  return {
    order: { ...view, customerPhone: order.customer_phone, paidAt: order.paid_at },
    items: view.items,
    travelers: view.travelers,
    paidAttempt: paid ? { reference: paid.reference, paymentId: paid.bold_payment_id } : null
  };
}
