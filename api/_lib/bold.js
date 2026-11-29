// Cliente de Bold: API de links de pago (checkout alojado en Bold) y firma de webhooks.
// Documentación: https://developers.bold.co/pagos-en-linea/api-link-de-pagos
//                https://developers.bold.co/webhook
import { createHmac, timingSafeEqual } from 'node:crypto';

export const BOLD_API = 'https://integrations.api.bold.co';
const LINK_ID = /^LNK_[A-Za-z0-9_-]{1,64}$/;
const LINK_STATUSES = ['ACTIVE', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED', 'EXPIRED'];

export class BoldError extends Error {
  // uncertain = no sabemos si Bold creó el link (timeout, 5xx, respuesta ilegible).
  constructor(code, { uncertain = false, status = 0 } = {}) { super(code); this.code = code; this.uncertain = uncertain; this.status = status; }
}

// Firma: hex(HMAC-SHA256(llave secreta, base64(cuerpo original))).
// En el ambiente de pruebas Bold usa una llave vacía.
export function signBody(raw, secret) {
  return createHmac('sha256', secret).update(Buffer.from(raw, 'utf8').toString('base64')).digest('hex');
}

export function validSignature(raw, signature, secret) {
  if (typeof raw !== 'string' || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  if (typeof secret !== 'string') return false;
  const expected = Buffer.from(signBody(raw, secret), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature.toLowerCase(), 'hex'));
}

// Bold documenta expiration_date como nanosegundos desde la época Unix.
// Se envía como número JSON entero exacto (sin pérdida de precisión).
export function expirationNanos(expiresAtMs) {
  return JSON.rawJSON((BigInt(Math.trunc(expiresAtMs)) * 1000000n).toString());
}

export function createLinkBody({ amount, reference, description, expiresAt, callbackUrl }) {
  const body = {
    amount_type: 'CLOSE',
    amount: { currency: 'COP', total_amount: amount, tip_amount: 0 },
    reference,
    description,
    expiration_date: expirationNanos(expiresAt)
  };
  if (callbackUrl && callbackUrl.startsWith('https://')) body.callback_url = callbackUrl;
  return JSON.stringify(body);
}

function checkCheckoutUrl(url, linkId) {
  let target;
  try { target = new URL(url); } catch { throw new BoldError('BOLD_INVALID_URL', { uncertain: true }); }
  if (target.protocol !== 'https:' || target.hostname !== 'checkout.bold.co' || target.username || target.password ||
      !target.pathname.split('/').includes(linkId)) throw new BoldError('BOLD_INVALID_URL', { uncertain: true });
  return target.href;
}

export function boldClient(config, fetcher = globalThis.fetch) {
  const headers = { Authorization: 'x-api-key ' + config.boldKey };

  async function call(path, init, timeout) {
    let response;
    try {
      response = await fetcher(BOLD_API + path, { ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(timeout) });
    } catch { throw new BoldError('BOLD_UNREACHABLE', { uncertain: true }); }
    let body = null;
    try { body = await response.json(); } catch { /* cuerpo vacío o ilegible */ }
    if (!response.ok) {
      const uncertain = response.status >= 500 || response.status === 429 || response.status === 408;
      throw new BoldError('BOLD_HTTP_' + response.status, { uncertain, status: response.status });
    }
    if (!body) throw new BoldError('BOLD_INVALID_RESPONSE', { uncertain: true });
    return body;
  }

  return {
    mock: false,
    async createLink(input) {
      const body = await call('/online/link/v1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: createLinkBody(input) }, 15000);
      const payload = body.payload || {};
      if (typeof payload.payment_link !== 'string' || !LINK_ID.test(payload.payment_link)) throw new BoldError('BOLD_INVALID_LINK', { uncertain: true });
      return { linkId: payload.payment_link, url: checkCheckoutUrl(payload.url, payload.payment_link) };
    },
    async getLink(linkId, timeout = 6000) {
      if (!LINK_ID.test(linkId)) throw new BoldError('BOLD_INVALID_LINK');
      const body = await call('/online/link/v1/' + encodeURIComponent(linkId), { method: 'GET' }, timeout);
      const data = body.payload && typeof body.payload === 'object' && body.payload.status ? body.payload : body;
      if (!LINK_STATUSES.includes(data.status)) throw new BoldError('BOLD_INVALID_STATUS', { uncertain: true });
      return {
        id: data.id || linkId,
        status: data.status,
        total: typeof data.total === 'number' ? data.total : null,
        reference: typeof data.reference === 'string' ? data.reference : null,
        isSandbox: typeof data.is_sandbox === 'boolean' ? data.is_sandbox : null,
        transactionId: typeof data.transaction_id === 'string' ? data.transaction_id : null,
        expirationDate: data.expiration_date ?? null
      };
    }
  };
}

// Simulador local para desarrollo y pruebas automáticas. Nunca se activa en Vercel
// (ver config.js). Los "pagos" se aprueban o rechazan en /__mock-bold/.
export function mockBoldClient({ origin = 'http://127.0.0.1:4173', failNext = [] } = {}) {
  const links = new Map();
  let counter = 0;
  return {
    mock: true,
    links,
    failNext, // lista de errores a lanzar en las próximas llamadas a createLink
    calls: { create: 0, get: 0 },
    async createLink(input) {
      this.calls.create++;
      const err = this.failNext.shift();
      if (err) throw err;
      const linkId = 'LNK_MOCK' + (++counter).toString().padStart(4, '0') + Math.random().toString(36).slice(2, 6).toUpperCase();
      // Valida el mismo cuerpo que se enviaría a Bold.
      const body = JSON.parse(createLinkBody(input));
      links.set(linkId, { id: linkId, status: 'ACTIVE', total: body.amount.total_amount, reference: body.reference,
        expiration: Number(BigInt(createLinkBody(input).match(/"expiration_date":(\d+)/)[1]) / 1000000n),
        callbackUrl: input.callbackUrl || null, transactionId: null });
      return { linkId, url: origin + '/__mock-bold/checkout/' + linkId };
    },
    async getLink(linkId) {
      this.calls.get++;
      const link = links.get(linkId);
      if (!link) throw new BoldError('BOLD_HTTP_404', { status: 404 });
      if (link.status === 'ACTIVE' && Date.now() > link.expiration) link.status = 'EXPIRED';
      return { id: link.id, status: link.status, total: link.total, reference: link.reference, isSandbox: true,
        transactionId: link.transactionId, expirationDate: link.expiration * 1e6 };
    },
    // Construye el webhook que enviaría Bold para un link simulado.
    webhookFor(linkId, type = 'SALE_APPROVED', overrides = {}) {
      const link = links.get(linkId);
      const paymentId = link.transactionId || ('MOCKPAY' + Math.random().toString(36).slice(2, 10).toUpperCase());
      if (type === 'SALE_APPROVED') { link.status = 'PAID'; link.transactionId = paymentId; }
      return JSON.stringify({
        id: overrides.id || crypto.randomUUID(), type, subject: paymentId, source: '/payments/links', spec_version: '1.0',
        time: Date.now() * 1e6,
        data: { payment_id: paymentId, merchant_id: overrides.merchantId || 'MOCKMERCHANT', created_at: new Date().toISOString(),
          amount: { currency: overrides.currency || 'COP', total: overrides.total ?? link.total, taxes: [], tip: 0 },
          metadata: { reference: overrides.reference || link.reference }, payment_method: 'CARD_WEB', integration: 'LINK' },
        datacontenttype: 'application/json'
      });
    }
  };
}
