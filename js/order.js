// Página privada de la orden. El estado del pago se consulta al servidor,
// que lo verifica con Bold; los parámetros de la URL de retorno no acreditan pagos.
// Después del pago, el cliente completa los datos de cada viajero y descarga el PDF.
import { money, formatDate, SERVICE_FEE_PERCENT } from './catalog.js';
import { COUNTRY_CODES, countryName } from './countries.js';
import { setupPage } from './page.js';

const WA_PHONE = '573246478239';
const ORDERS_KEY = 'mt-orders-v1';
const PHOTO_MAX = 2.3 * 1024 * 1024; // el servidor acepta hasta 2,5 MB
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
let order = null, error = '', paying = false, polls = 0, timer = null, pdfBusy = false;
// Borradores de viajeros: sobreviven a cada nuevo render (idioma, guardado de otro viajero).
const drafts = {};

const STATUS = {
  awaiting_payment: { tone: 'warn', es: ['Pago pendiente', 'Aún no hemos recibido el pago de esta reserva.'], en: ['Payment pending', 'We have not received the payment for this booking yet.'] },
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
const TRAVELER_ERRORS = {
  CONSENT_REQUIRED: ['Debes autorizar el tratamiento de los datos.', 'You must authorize the processing of the data.'],
  PHOTO_REQUIRED: ['Sube la foto del pasaporte.', 'Upload the passport photo.'],
  INVALID_PHOTO: ['La foto debe ser una imagen JPG o PNG.', 'The photo must be a JPG or PNG image.'],
  PHOTO_TOO_LARGE: ['La foto es demasiado pesada. Intenta con otra.', 'The photo is too large. Try another one.'],
  BODY_TOO_LARGE: ['La foto es demasiado pesada. Intenta con otra.', 'The photo is too large. Try another one.'],
  TOO_MANY_REQUESTS: ['Demasiados intentos. Espera unos minutos.', 'Too many attempts. Please wait a few minutes.'],
  name: ['Escribe el nombre completo como aparece en el pasaporte.', 'Enter the full name as it appears in the passport.'],
  nationality: ['Elige la nacionalidad.', 'Choose the nationality.'],
  birthDate: ['Revisa la fecha de nacimiento.', 'Check the date of birth.']
};

const bogotaToday = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);

function countryOptions(selected) {
  const list = COUNTRY_CODES.map(code => [code, countryName(code, lang)]).sort((a, b) => a[1].localeCompare(b[1], lang));
  return `<option value="">${L('Selecciona…', 'Select…')}</option>` +
    list.map(([code, name]) => `<option value="${code}" ${code === selected ? 'selected' : ''}>${esc(name)}</option>`).join('');
}

function travelersHtml() {
  const t = order.travelers;
  if (!t || t.required === 0) return '';
  const byPos = new Map(t.list.map(x => [x.position, x]));
  const cards = [];
  for (let pos = 0; pos < t.required; pos++) {
    const savedT = byPos.get(pos);
    const d = drafts[pos] || (drafts[pos] = { name: savedT?.name || '', nationality: savedT?.nationality || '', birthDate: savedT?.birthDate || '', photo: '', preview: '', consent: false, msg: '', err: '', busy: false });
    const done = savedT && savedT.hasPhoto;
    const id = 'tv' + pos;
    cards.push(`
      <li class="traveler-card${done ? ' is-done' : ''}">
        <form class="mt-form traveler-form" data-pos="${pos}" novalidate>
          <div class="traveler-head"><h3>${L('Viajero', 'Traveler')} ${pos + 1}</h3>
            <span class="mt-chip ${done ? 'is-confirmed' : 'is-pending_review'}">${done ? L('Completo', 'Complete') : L('Pendiente', 'Pending')}</span></div>
          <div class="mt-field"><label for="${id}-name">${L('Nombre completo (como en el pasaporte)', 'Full name (as in the passport)')}<span class="mt-req" aria-hidden="true">*</span></label>
            <input id="${id}-name" name="name" autocomplete="off" maxlength="100" required value="${esc(d.name)}"></div>
          <div class="traveler-row">
            <div class="mt-field"><label for="${id}-nat">${L('Nacionalidad', 'Nationality')}<span class="mt-req" aria-hidden="true">*</span></label>
              <select id="${id}-nat" name="nationality" required>${countryOptions(d.nationality)}</select></div>
            <div class="mt-field"><label for="${id}-born">${L('Fecha de nacimiento', 'Date of birth')}<span class="mt-req" aria-hidden="true">*</span></label>
              <input id="${id}-born" name="birthDate" type="date" min="1900-01-01" max="${bogotaToday()}" required value="${esc(d.birthDate)}"></div>
          </div>
          <div class="mt-field"><label for="${id}-photo">${L('Foto del pasaporte (página de datos)', 'Passport photo (data page)')}${done ? '' : '<span class="mt-req" aria-hidden="true">*</span>'}</label>
            <input id="${id}-photo" name="photo" type="file" accept="image/jpeg,image/png,image/heic,image/heif,image/webp,image/*" aria-describedby="${id}-photo-hint">
            <p class="mt-hint" id="${id}-photo-hint">${done && !d.photo ? L('✓ Foto recibida. Sube otra solo si quieres reemplazarla.', '✓ Photo received. Upload another only to replace it.') : L('Foto clara, sin reflejos, donde se lean todos los datos. JPG o PNG.', 'A clear photo without glare where all details can be read. JPG or PNG.')}</p>
            ${d.preview ? `<img class="traveler-preview" src="${d.preview}" alt="${L('Vista previa del pasaporte', 'Passport preview')}">` : ''}</div>
          <div class="mt-field mt-check"><label><input type="checkbox" name="consent" ${d.consent ? 'checked' : ''}> <span>${L(
            'Autorizo a Medallo Tour a tratar estos datos, incluida la foto del pasaporte (dato sensible), para los trámites que exigen las autoridades para operar los tours, según la <a href="/terminos.html#datos" target="_blank" rel="noopener">Política de tratamiento de datos</a>. Si no son mis datos, declaro que tengo la autorización de este viajero.',
            'I authorize Medallo Tour to process this data, including the passport photo (sensitive data), for the procedures the authorities require to run the tours, under the <a href="/terminos.html?lang=en#datos" target="_blank" rel="noopener">Data protection policy</a>. If this is not my own data, I confirm I have this traveler’s permission.')}</span></label></div>
          ${d.err ? `<p class="mt-alert" role="alert">${esc(d.err)}</p>` : ''}${d.msg ? `<p class="mt-ok" role="status">${esc(d.msg)}</p>` : ''}
          <button type="submit" class="btn btn-red btn-sm" ${d.busy ? 'disabled' : ''}>${d.busy ? L('Guardando…', 'Saving…') : done ? L('Actualizar datos', 'Update details') : L('Guardar viajero', 'Save traveler')}</button>
        </form>
      </li>`);
  }
  const missing = t.required - t.complete;
  return `
    <section class="order-travelers" aria-labelledby="tvTitle">
      <div class="traveler-title"><h2 id="tvTitle">${L('Datos de los viajeros', 'Traveler details')}</h2>
        <span class="mt-chip ${missing ? 'is-pending_review' : 'is-confirmed'}">${t.complete} ${L('de', 'of')} ${t.required} ${L('completos', 'complete')}</span></div>
      <p class="mt-hint">${L('Las autoridades exigen estos datos para operar los tours. Necesitamos uno por cada persona que viaja. Solo nuestro equipo de operación puede ver las fotos.', 'The authorities require this information to run the tours. We need one for each person traveling. Only our operations team can see the photos.')}</p>
      <ol class="traveler-list">${cards.join('')}</ol>
    </section>`;
}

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
  const paid = order.depositStatus === 'paid';
  const missing = order.travelers ? order.travelers.required - order.travelers.complete : 0;
  const waText = L(`¡Hola, Medallo Tour! 👋 Tengo una reserva en línea: ${order.reference}.`, `Hi, Medallo Tour! 👋 I have an online booking: ${order.reference}.`);
  const privateLink = location.origin + '/pedido.html#' + order.id + '.' + token;
  // Conserva lo que el cliente esté escribiendo antes de volver a pintar.
  captureDrafts();
  root.innerHTML = `
    <div class="order-card">
      <p class="kicker">${L('Reserva', 'Booking')} ${esc(order.reference)}</p>
      ${order.env === 'test' ? `<p class="mt-test">${L('Modo de pruebas: este pago es simulado.', 'Test mode: this payment is simulated.')}</p>` : ''}
      <div class="order-status is-${verifying ? 'warn' : st.tone}" role="status">
        <h1>${esc(verifying ? L('Verificando tu pago…', 'Verifying your payment…') : rejected ? L('Pago rechazado', 'Payment declined') : title)}</h1>
        <p>${esc(verifying ? L('Estamos consultando a Bold. Esto puede tardar unos minutos; no vuelvas a pagar.', 'We are checking with Bold. This can take a few minutes; please do not pay again.') : rejected ? L('Bold no aprobó el pago. No se hizo ningún cobro; puedes intentarlo de nuevo con otro medio de pago.', 'Bold did not approve the payment. You were not charged; you can try again with another payment method.') : text)}</p>
      </div>
      ${paid && missing > 0 ? `<p class="mt-alert order-missing">${esc(L(`Falta completar los datos de ${missing} viajero(s). Los necesitamos para confirmar tu reserva.`, `Details for ${missing} traveler(s) are missing. We need them to confirm your booking.`))} <a class="mt-link" href="#tvTitle">${L('Completar ahora', 'Complete now')}</a></p>` : ''}
      <ul class="mt-lines">${order.items.map(i => `
        <li class="mt-line">
          <div class="mt-line-head"><strong>${esc(i.tourName[lang] || i.tourName.es)}</strong>${i.variantName && i.variantId !== 'standard' ? `<span class="mt-chip">${esc(i.variantName[lang] || i.variantName.es)}</span>` : ''}
            ${paid ? `<span class="mt-chip is-${i.bookingStatus}">${esc(tx(ITEM[i.bookingStatus] || ITEM.pending_review))}</span>` : ''}</div>
          <p class="mt-line-meta">${esc(formatDate(i.date, lang))}${i.time ? ' · ' + esc(i.time) : ''} · ${i.people} ${i.mode === 'group' ? L('pasajeros', 'passengers') : L('personas', 'people')}</p>
          <dl class="mt-sum is-compact"><div><dt>${L('Total', 'Total')}</dt><dd>${fmt(i.total)}</dd></div><div class="is-deposit"><dt>${L('Anticipo', 'Deposit')}</dt><dd>${fmt(i.deposit)}</dd></div><div><dt>${L('Saldo', 'Balance')}</dt><dd>${fmt(i.balance)}</dd></div></dl>
          ${REFUND[i.refundStatus] ? `<p class="mt-hint">${esc(tx(REFUND[i.refundStatus]))}${i.refundAmount ? ' · ' + fmt(i.refundAmount) : ''}</p>` : ''}
        </li>`).join('')}</ul>
      <dl class="mt-sum mt-total">
        <div><dt>${L('Precio total de los servicios', 'Total price of services')}</dt><dd>${fmt(order.total)}</dd></div>
        <div><dt>${L('Anticipo', 'Deposit')}</dt><dd>${fmt(order.deposit)}</dd></div>
        <div><dt>${L(`Tasa de servicio (${SERVICE_FEE_PERCENT}% del anticipo)`, `Service fee (${SERVICE_FEE_PERCENT}% of the deposit)`)}</dt><dd>${fmt(order.serviceFee)}</dd></div>
        <div class="is-deposit is-charge"><dt>${paid ? L('Pagado en línea', 'Paid online') : L('Total a pagar en línea', 'Total to pay online')}</dt><dd>${fmt(order.charge)}</dd></div>
        <div><dt>${L('Saldo presencial (efectivo o datáfono)', 'Balance in person (cash or card terminal)')}</dt><dd>${fmt(order.balance)}</dd></div>
      </dl>
      ${error ? `<p class="mt-alert" role="alert">${esc(error)}</p>` : ''}
      <div class="order-actions">
        ${order.canPay && !verifying ? `<button type="button" class="btn btn-red" id="payBtn" ${paying ? 'disabled' : ''}>${paying ? L('Preparando el pago…', 'Preparing payment…') : L('Pagar ', 'Pay ') + fmt(order.charge)}</button>` : ''}
        ${paid || order.depositStatus === 'voided' ? `<button type="button" class="btn btn-yellow" id="pdfBtn" ${pdfBusy ? 'disabled' : ''}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg><span>${pdfBusy ? L('Generando PDF…', 'Creating PDF…') : L('Descargar PDF de la reserva', 'Download booking PDF')}</span></button>` : ''}
        <a class="btn btn-ghost" target="_blank" rel="noopener" href="https://wa.me/${WA_PHONE}?text=${encodeURIComponent(waText)}"><svg class="icon-wa" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><use href="#wa-path"/></svg><span>${L('Escribir por WhatsApp', 'Message on WhatsApp')}</span></a>
      </div>
      ${paid ? travelersHtml() : ''}
      <div class="order-private">
        <p class="mt-h">${L('Enlace privado de tu reserva', 'Your booking’s private link')}</p>
        <p class="mt-hint">${L('Guárdalo para consultar el estado desde otro dispositivo. No lo compartas.', 'Save it to check the status from another device. Do not share it.')}</p>
        <div class="order-copy"><input type="text" readonly value="${esc(privateLink)}" aria-label="${L('Enlace privado', 'Private link')}"><button type="button" class="btn btn-yellow btn-sm" id="copyBtn">${L('Copiar', 'Copy')}</button></div>
      </div>
      <p class="mt-hint"><a class="mt-link" href="/terminos.html${lang === 'en' ? '?lang=en' : ''}" target="_blank" rel="noopener">${L('Términos y condiciones', 'Terms and conditions')}</a> · ${L('Versión aceptada', 'Accepted version')}: ${esc(order.policyVersion)}</p>
      <a class="mt-link" href="/">${L('← Volver a los tours', '← Back to tours')}</a>
    </div>`;
  const pay = document.getElementById('payBtn');
  if (pay) pay.addEventListener('click', payNow);
  const pdf = document.getElementById('pdfBtn');
  if (pdf) pdf.addEventListener('click', downloadPdf);
  document.getElementById('copyBtn').addEventListener('click', e => {
    const input = root.querySelector('.order-copy input');
    input.select();
    (navigator.clipboard ? navigator.clipboard.writeText(input.value) : Promise.reject()).then(
      () => { e.target.textContent = L('Copiado', 'Copied'); }, () => { document.execCommand && document.execCommand('copy'); });
  });
  root.querySelectorAll('.traveler-form').forEach(wireTraveler);
}

function captureDrafts() {
  root.querySelectorAll('.traveler-form').forEach(form => {
    const d = drafts[form.dataset.pos];
    if (!d) return;
    d.name = form.elements.name.value;
    d.nationality = form.elements.nationality.value;
    d.birthDate = form.elements.birthDate.value;
    d.consent = form.elements.consent.checked;
  });
}

// Reduce la foto en el navegador (máx. 2000 px, JPEG) para que suba rápido desde el celular.
async function compressPhoto(file) {
  let source;
  try { source = await createImageBitmap(file); }
  catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image(); const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }
  const w = source.width, h = source.height;
  const scale = Math.min(1, 2000 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  let blob = null;
  for (const q of [0.85, 0.75, 0.62, 0.5]) {
    blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= PHOTO_MAX) break;
  }
  if (!blob || blob.size > PHOTO_MAX) throw new Error('size');
  const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  return { dataUrl, preview: URL.createObjectURL(blob) };
}

function wireTraveler(form) {
  const pos = Number(form.dataset.pos);
  const d = drafts[pos];
  form.elements.photo.addEventListener('change', async () => {
    const file = form.elements.photo.files[0];
    if (!file) return;
    captureDrafts();
    d.err = ''; d.msg = L('Preparando la foto…', 'Preparing the photo…'); render();
    try {
      const out = await compressPhoto(file);
      if (d.preview) URL.revokeObjectURL(d.preview);
      d.photo = out.dataUrl; d.preview = out.preview; d.msg = '';
    } catch { d.photo = ''; d.msg = ''; d.err = L('No pudimos leer esa imagen. Usa una foto JPG o PNG.', 'We could not read that image. Use a JPG or PNG photo.'); }
    render();
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    captureDrafts();
    d.err = ''; d.msg = '';
    const t = order.travelers.list.find(x => x.position === pos);
    if (d.name.trim().length < 3) d.err = tx(TRAVELER_ERRORS.name);
    else if (!d.nationality) d.err = tx(TRAVELER_ERRORS.nationality);
    else if (!d.birthDate) d.err = tx(TRAVELER_ERRORS.birthDate);
    else if (!d.photo && !(t && t.hasPhoto)) d.err = tx(TRAVELER_ERRORS.PHOTO_REQUIRED);
    else if (!d.consent) d.err = tx(TRAVELER_ERRORS.CONSENT_REQUIRED);
    if (d.err) { render(); return; }
    d.busy = true; render();
    try {
      const res = await fetch('/api/traveler', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ id: orderId, position: pos, name: d.name, nationality: d.nationality, birthDate: d.birthDate, consent: true, photo: d.photo || undefined })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        order.travelers = body;
        if (d.preview) URL.revokeObjectURL(d.preview);
        Object.assign(d, { photo: '', preview: '', consent: false, msg: L('✓ Datos guardados.', '✓ Details saved.') });
      } else {
        d.err = tx(TRAVELER_ERRORS[body.field] || TRAVELER_ERRORS[body.error] || ['No pudimos guardar los datos. Intenta de nuevo.', 'We could not save the details. Please try again.']);
      }
    } catch { d.err = L('Sin conexión. Intenta de nuevo.', 'Offline. Please try again.'); }
    d.busy = false;
    render();
  });
}

async function downloadPdf() {
  if (pdfBusy) return;
  pdfBusy = true; error = ''; render();
  try {
    const res = await fetch(`/api/order-pdf?id=${encodeURIComponent(orderId)}&lang=${lang}`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `Medallo-Tour-${order.reference}.pdf`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch { error = L('No pudimos generar el PDF. Intenta de nuevo.', 'We could not create the PDF. Please try again.'); }
  pdfBusy = false;
  render();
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
