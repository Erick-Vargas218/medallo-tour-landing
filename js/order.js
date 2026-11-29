// Página privada de la orden. El estado del pago se consulta al servidor,
// que lo verifica con Bold; los parámetros de la URL de retorno no acreditan pagos.
import { money, formatDate } from './catalog.js';
import { setupPage } from './page.js';

const WA_PHONE = '573246478239';
const ORDERS_KEY = 'mt-orders-v1';
const root = document.getElementById('orderRoot');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k, f) { try { return JSON.parse(localStorage.getItem(k)) || f; } catch { return f; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } } };

let lang = 'es';
const L = (es, en) => (lang === 'en' ? en : es);
const fmt = n => money(n, lang);

// Acceso: #id.token (enlace privado) o ?pedido=id (retorno de Bold) + token guardado en este navegador.
const params = new URLSearchParams(location.search);
let orderId = params.get('pedido') || params.get('orden') || '';
let token = '';
const hash = location.hash.slice(1);
if (/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(hash)) [orderId, token] = hash.split('.');
const saved = store.get(ORDERS_KEY, {});
if (orderId && !token && saved[orderId]) token = saved[orderId].token;
if (orderId && token && !saved[orderId]) { saved[orderId] = { token, at: Date.now() }; store.set(ORDERS_KEY, saved); }
// Quita el token de la barra de direcciones y del historial.
if (hash) history.replaceState(null, '', location.pathname + (orderId ? '?orden=' + orderId : ''));

const fromBold = params.has('pedido');
let order = null, error = '', paying = false, polls = 0, timer = null;

const STATUS = {
  awaiting_payment: { tone: 'warn', es: ['Pago pendiente', 'Aún no hemos recibido el anticipo de esta reserva.'], en: ['Payment pending', 'We have not received the deposit for this booking yet.'] },
  payment_processing: { tone: 'warn', es: ['Pago en proceso', 'Bold está procesando tu pago. Esta página se actualiza sola.'], en: ['Payment processing', 'Bold is processing your payment. This page updates automatically.'] },
  paid_pending_review: { tone: 'ok', es: ['Anticipo recibido · Pendiente de revisión', 'Recibimos tu anticipo. Tu reserva está pendiente de confirmación por nuestro equipo.'], en: ['Deposit received · Pending review', 'We received your deposit. Your booking is pending confirmation by our team.'] },
  adjustment: { tone: 'warn', es: ['Necesitamos coordinar un ajuste', 'Recibimos tu anticipo. Te contactaremos por WhatsApp para coordinar un cambio en tu reserva.'], en: ['We need to arrange a change', 'We received your deposit. We will contact you on WhatsApp to arrange a change to your booking.'] },
  confirmed: { tone: 'ok', es: ['Reserva confirmada', 'Nuestro equipo confirmó tus servicios. El saldo se paga el día del servicio.'], en: ['Booking confirmed', 'Our team confirmed your services. The balance is paid on the day of the service.'] },
  cancelled: { tone: 'bad', es: ['Reserva cancelada', 'Escríbenos por WhatsApp si tienes preguntas sobre esta reserva.'], en: ['Booking cancelled', 'Message us on WhatsApp if you have questions about this booking.'] },
  voided: { tone: 'bad', es: ['Pago anulado', 'El pago del anticipo fue anulado. Escríbenos por WhatsApp.'], en: ['Payment voided', 'The deposit payment was voided. Message us on WhatsApp.'] }
};
const ITEM = {
  pending_review: ['Pendiente de revisión', 'Pending review'], confirmed: ['Confirmado', 'Confirmed'],
  adjustment: ['Requiere ajuste', 'Needs a change'], cancelled: ['Cancelado', 'Cancelled']
};
const REFUND = { review: ['Devolución en revisión', 'Refund under review'], partial: ['Devolución parcial', 'Partial refund'], refunded: ['Anticipo devuelto', 'Deposit refunded'], not_refunded: ['Sin devolución', 'No refund'] };
const tx = pair => (lang === 'en' ? pair[1] : pair[0]);

function render() {
  if (!orderId || !token) {
    root.innerHTML = `<div class="order-card"><h1 class="section-title">${L('Tu reserva', 'Your booking')}</h1>
      <p class="section-lead">${L('No encontramos el acceso a esta reserva en este navegador. Abre el enlace privado que guardaste al reservar, o escríbenos por WhatsApp con tu número de reserva.', 'We could not find access to this booking in this browser. Open the private link you saved when booking, or message us on WhatsApp with your booking number.')}</p>
      <a class="btn btn-red" target="_blank" rel="noopener" href="https://wa.me/${WA_PHONE}">${L('Escribir por WhatsApp', 'Message on WhatsApp')}</a></div>`;
    return;
  }
  if (!order) { root.innerHTML = `<p class="mt-empty">${esc(error || L('Cargando tu reserva…', 'Loading your booking…'))}</p>`; return; }
  const st = STATUS[order.status] || STATUS.awaiting_payment;
  const [title, text] = lang === 'en' ? st.en : st.es;
  const verifying = fromBold && order.status === 'awaiting_payment' && order.lastPayment === 'open' && polls < 24;
  const rejected = order.status === 'awaiting_payment' && order.lastPayment === 'rejected';
  const waText = L(`¡Hola, Medallo Tour! 👋 Tengo una reserva en línea: ${order.reference}.`, `Hi, Medallo Tour! 👋 I have an online booking: ${order.reference}.`);
  const privateLink = location.origin + '/pedido.html#' + order.id + '.' + token;
  root.innerHTML = `
    <div class="order-card">
      <p class="kicker">${L('Reserva', 'Booking')} ${esc(order.reference)}</p>
      ${order.env === 'test' ? `<p class="mt-test">${L('Modo de pruebas: este pago es simulado.', 'Test mode: this payment is simulated.')}</p>` : ''}
      <div class="order-status is-${verifying ? 'warn' : st.tone}" role="status">
        <h1>${esc(verifying ? L('Verificando tu pago…', 'Verifying your payment…') : rejected ? L('Pago rechazado', 'Payment declined') : title)}</h1>
        <p>${esc(verifying ? L('Estamos consultando a Bold. Esto puede tardar unos minutos; no vuelvas a pagar.', 'We are checking with Bold. This can take a few minutes; please do not pay again.') : rejected ? L('Bold no aprobó el pago. No se hizo ningún cobro; puedes intentarlo de nuevo con otro medio de pago.', 'Bold did not approve the payment. You were not charged; you can try again with another payment method.') : text)}</p>
      </div>
      <ul class="mt-lines">${order.items.map(i => `
        <li class="mt-line">
          <div class="mt-line-head"><strong>${esc(i.tourName[lang] || i.tourName.es)}</strong>${i.variantName && i.variantId !== 'standard' ? `<span class="mt-chip">${esc(i.variantName[lang] || i.variantName.es)}</span>` : ''}
            ${order.depositStatus === 'paid' ? `<span class="mt-chip is-${i.bookingStatus}">${esc(tx(ITEM[i.bookingStatus] || ITEM.pending_review))}</span>` : ''}</div>
          <p class="mt-line-meta">${esc(formatDate(i.date, lang))}${i.time ? ' · ' + esc(i.time) : ''} · ${i.people} ${i.mode === 'group' ? L('pasajeros', 'passengers') : L('personas', 'people')}</p>
          <dl class="mt-sum is-compact"><div><dt>${L('Total', 'Total')}</dt><dd>${fmt(i.total)}</dd></div><div class="is-deposit"><dt>${L('Anticipo', 'Deposit')}</dt><dd>${fmt(i.deposit)}</dd></div><div><dt>${L('Saldo', 'Balance')}</dt><dd>${fmt(i.balance)}</dd></div></dl>
          ${REFUND[i.refundStatus] ? `<p class="mt-hint">${esc(tx(REFUND[i.refundStatus]))}${i.refundAmount ? ' · ' + fmt(i.refundAmount) : ''}</p>` : ''}
        </li>`).join('')}</ul>
      <dl class="mt-sum mt-total">
        <div><dt>${L('Precio total', 'Total price')}</dt><dd>${fmt(order.total)}</dd></div>
        <div class="is-deposit"><dt>${order.depositStatus === 'paid' ? L('Anticipo pagado', 'Deposit paid') : L('Anticipo', 'Deposit')}</dt><dd>${fmt(order.deposit)}</dd></div>
        <div><dt>${L('Saldo presencial (efectivo o datáfono)', 'Balance in person (cash or card terminal)')}</dt><dd>${fmt(order.balance)}</dd></div>
      </dl>
      ${error ? `<p class="mt-alert" role="alert">${esc(error)}</p>` : ''}
      <div class="order-actions">
        ${order.canPay && !verifying ? `<button type="button" class="btn btn-red" id="payBtn" ${paying ? 'disabled' : ''}>${paying ? L('Preparando el pago…', 'Preparing payment…') : L('Pagar anticipo de ', 'Pay deposit of ') + fmt(order.deposit)}</button>` : ''}
        <a class="btn btn-ghost" target="_blank" rel="noopener" href="https://wa.me/${WA_PHONE}?text=${encodeURIComponent(waText)}"><svg class="icon-wa" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><use href="#wa-path"/></svg><span>${L('Escribir por WhatsApp', 'Message on WhatsApp')}</span></a>
      </div>
      <div class="order-private">
        <p class="mt-h">${L('Enlace privado de tu reserva', 'Your booking’s private link')}</p>
        <p class="mt-hint">${L('Guárdalo para consultar el estado desde otro dispositivo. No lo compartas.', 'Save it to check the status from another device. Do not share it.')}</p>
        <div class="order-copy"><input type="text" readonly value="${esc(privateLink)}" aria-label="${L('Enlace privado', 'Private link')}"><button type="button" class="btn btn-yellow btn-sm" id="copyBtn">${L('Copiar', 'Copy')}</button></div>
      </div>
      <a class="mt-link" href="/">${L('← Volver a los tours', '← Back to tours')}</a>
    </div>`;
  const pay = document.getElementById('payBtn');
  if (pay) pay.addEventListener('click', payNow);
  document.getElementById('copyBtn').addEventListener('click', e => {
    const input = root.querySelector('.order-copy input');
    input.select();
    (navigator.clipboard ? navigator.clipboard.writeText(input.value) : Promise.reject()).then(
      () => { e.target.textContent = L('Copiado', 'Copied'); }, () => { document.execCommand && document.execCommand('copy'); });
  });
}

async function load() {
  try {
    const res = await fetch('/api/order?id=' + encodeURIComponent(orderId), { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      order = body; error = '';
      if (order.depositStatus === 'paid') { try { localStorage.removeItem('mt-cart-v1'); sessionStorage.removeItem('mt-checkout-pending-v1'); } catch { /* */ } }
    } else error = res.status === 404 ? L('No encontramos esta reserva.', 'We could not find this booking.') : L('No pudimos cargar tu reserva. Intenta de nuevo.', 'We could not load your booking. Please try again.');
  } catch { error = L('Sin conexión. Reintentando…', 'Offline. Retrying…'); }
  render();
  schedule();
}

function schedule() {
  clearTimeout(timer);
  const waiting = !order || order.status === 'payment_processing' || (fromBold && order.status === 'awaiting_payment' && order.lastPayment === 'open');
  if (waiting && polls < 40) { polls++; timer = setTimeout(load, polls < 24 ? 5000 : 15000); }
}

async function payNow() {
  if (paying) return;
  paying = true; error = ''; render();
  try {
    const res = await fetch('/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ action: 'pay', id: orderId }) });
    const body = await res.json().catch(() => ({}));
    const state = body.payment && body.payment.state;
    if (res.ok && state === 'redirect') { location.assign(body.payment.url); return; }
    if (res.ok && state === 'in_progress') error = L('Estamos preparando tu pago; intenta en unos segundos.', 'We are preparing your payment; try again in a few seconds.');
    else if (!res.ok) error = body.error === 'PAYMENTS_DISABLED' ? L('El pago en línea no está disponible. Escríbenos por WhatsApp.', 'Online payment is not available. Message us on WhatsApp.') : L('No pudimos preparar el pago. Intenta de nuevo; no se hará un cobro doble.', 'We could not prepare the payment. Try again; you will not be charged twice.');
  } catch { error = L('Sin conexión.', 'Offline.'); }
  paying = false;
  await load();
}

setupPage(value => { lang = value; render(); });
if (orderId && token) load(); else render();
