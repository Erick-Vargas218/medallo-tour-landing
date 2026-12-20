// Carrito de reservas con pago de anticipos (Bold). Usa el mismo catálogo que
// el servidor; los importes que se muestran aquí se recalculan al pagar.
// Se guarda en el navegador solo la selección (tour, fecha, personas, modalidad).
// Direcciones, vuelos y notas viven en sessionStorage; nombre y teléfono no se guardan.
import {
  TOURS, tourById, quoteItem, validateItem, CatalogError, ERRORS, PENDING_REASONS, LIMITS,
  money, dateBounds, depositLabel, formatDate, CATALOG_VERSION, SERVICE_FEE_PERCENT
} from './catalog.js';

const WA_PHONE = '573246478239';
const CART_KEY = 'mt-cart-v1';
const OPS_KEY = 'mt-cart-ops-v1';
const PENDING_KEY = 'mt-checkout-pending-v1';
const ORDERS_KEY = 'mt-orders-v1';

const store = {
  get(area, key, fallback) { try { const v = window[area].getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(area, key, value) { try { window[area].setItem(key, JSON.stringify(value)); } catch { /* modo privado */ } },
  del(area, key) { try { window[area].removeItem(key); } catch { /* modo privado */ } }
};

const lang = () => (document.documentElement.lang === 'en' ? 'en' : 'es');
const L = (es, en) => (lang() === 'en' ? en : es);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tx = obj => (obj ? obj[lang()] || obj.es : '');
const fmt = n => money(n, lang());
const randomToken = () => { const b = new Uint8Array(32); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : randomToken().slice(0, 22));

let config = { paymentsEnabled: false, env: 'test', policyVersion: '' };
let items = [];

/* ---------------- Estado ---------------- */

function load() {
  const saved = store.get('localStorage', CART_KEY, null);
  const ops = store.get('sessionStorage', OPS_KEY, {});
  items = (saved && Array.isArray(saved.items) ? saved.items : [])
    .filter(i => tourById(i.tourId)?.bookable)
    .slice(0, LIMITS.maxItems)
    .map(i => ({ ...i, ...(ops[i.key] || {}) }));
}
function save() {
  const keep = ['key', 'tourId', 'variantId', 'date', 'people', 'time', 'ageConfirmed'];
  store.set('localStorage', CART_KEY, { v: CATALOG_VERSION, items: items.map(i => Object.fromEntries(keep.map(k => [k, i[k]]))) });
  store.set('sessionStorage', OPS_KEY, Object.fromEntries(items.map(i => [i.key, { pickup: i.pickup || '', flight: i.flight || '', notes: i.notes || '' }])));
  // Cualquier cambio del carrito invalida un pago pendiente de reintento.
  store.del('sessionStorage', PENDING_KEY);
  renderBadge();
}

function lineQuote(item) {
  try { return { ok: true, q: validateItem(item) }; }
  catch (e) {
    if (e instanceof CatalogError) {
      try { return { ok: false, q: quoteItem(item), error: e }; } catch { return { ok: false, q: null, error: e }; }
    }
    throw e;
  }
}
function totals() {
  return items.reduce((acc, item) => {
    const { q } = lineQuote(item);
    if (q) { acc.total += q.total; acc.deposit += q.deposit; acc.balance += q.balance; acc.serviceFee += q.serviceFee; acc.charge += q.charge; }
    return acc;
  }, { total: 0, deposit: 0, balance: 0, serviceFee: 0, charge: 0 });
}
const feeLabel = () => L(`Tasa de servicio (${SERVICE_FEE_PERCENT}% del anticipo)`, `Service fee (${SERVICE_FEE_PERCENT}% of the deposit)`);

/* ---------------- UI base ---------------- */

const icons = {
  cart: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="21" r="1.4"/><circle cx="19" cy="21" r="1.4"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  wa: '<svg class="icon-wa" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><use href="#wa-path"/></svg>'
};

function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

const headerBtn = el(`<button type="button" class="cart-btn" id="cartBtn" aria-haspopup="dialog" aria-controls="cartPanel">${icons.cart}<span class="cart-count" aria-hidden="true">0</span><span class="sr-only cart-label"></span></button>`);
const editor = el(`<dialog class="mt-dialog" id="cartEditor" aria-labelledby="ceTitle"></dialog>`);
const panel = el(`<dialog class="mt-dialog mt-drawer" id="cartPanel" aria-labelledby="cpTitle"></dialog>`);
const live = el('<div class="sr-only" aria-live="polite" id="cartLive"></div>');

function announce(msg) { live.textContent = ''; setTimeout(() => { live.textContent = msg; }, 30); }

function renderBadge() {
  const n = items.length;
  headerBtn.querySelector('.cart-count').textContent = String(n);
  headerBtn.classList.toggle('has-items', n > 0);
  headerBtn.querySelector('.cart-label').textContent = L(`Carrito de reservas, ${n} servicios`, `Booking cart, ${n} services`);
  headerBtn.title = L('Carrito de reservas', 'Booking cart');
}

function decorateCards() {
  document.querySelectorAll('.tour-card .tour-details[data-tour]').forEach(btn => {
    const id = btn.getAttribute('data-tour');
    const tour = tourById(id);
    const body = btn.closest('.tour-body');
    if (!tour || !body) return;
    body.querySelectorAll('.tour-deposit, .tour-add, .tour-pending').forEach(n => n.remove());
    if (tour.bookable) {
      body.querySelector('.tour-tag').insertAdjacentElement('afterend', el(`<p class="tour-deposit">${esc(depositLabel(tour, lang()))}</p>`));
      const add = el(`<button type="button" class="btn btn-yellow btn-block tour-add" data-add-cart="${id}">${icons.cart}<span>${L('Agregar al carrito', 'Add to cart')}</span></button>`);
      body.querySelector('.wa-link').insertAdjacentElement('beforebegin', add);
    } else if (tour.reason) {
      body.querySelector('.tour-tag').insertAdjacentElement('afterend', el(`<p class="tour-pending">${esc(tx(PENDING_REASONS[tour.reason]))}</p>`));
    }
  });
}

/* ---------------- Editor de un servicio ---------------- */

let editing = null; // { key?, tourId }

function field(id, label, control, hint = '') {
  return `<div class="mt-field" data-field="${id}"><label for="ce-${id}">${label}</label>${control}${hint ? `<p class="mt-hint" id="ce-${id}-hint">${hint}</p>` : ''}<p class="mt-error" id="ce-${id}-err" aria-live="polite"></p></div>`;
}

function weekdaysText(tour) {
  if (!tour.weekdays) return '';
  const names = lang() === 'en' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] : ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  return L('Opera: ', 'Runs: ') + tour.weekdays.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => names[d]).join(', ');
}

function openEditor(tourId, key = null) {
  const tour = tourById(tourId);
  if (!tour || !tour.bookable) return;
  const current = key ? items.find(i => i.key === key) : null;
  const v = current || { tourId, variantId: tour.variants[0].id, people: tour.minPeople, date: '', time: '', pickup: '', flight: '', notes: '', ageConfirmed: false };
  editing = { key, tourId };
  const { min, max } = dateBounds();
  const f = tour.fields || {};
  const req = '<span class="mt-req" aria-hidden="true">*</span>';
  const groupHint = tour.mode === 'group' ? tx(tour.groupNote) : L(`Máximo ${tour.maxPeople} personas en línea.`, `Up to ${tour.maxPeople} people online.`);
  editor.innerHTML = `
    <form class="mt-form" method="dialog" novalidate>
      <header class="mt-dialog-head">
        <h2 id="ceTitle">${esc(tx(tour.name))}</h2>
        <button type="button" class="mt-close" data-close aria-label="${L('Cerrar', 'Close')}">${icons.close}</button>
      </header>
      <div class="mt-dialog-body">
        ${tour.variants.length > 1 ? field('variantId', L('Modalidad', 'Option') + req,
          `<select id="ce-variantId" name="variantId">${tour.variants.map(o => `<option value="${o.id}" ${o.id === v.variantId ? 'selected' : ''}>${esc(tx(o.name))} · ${fmt(o.total)}</option>`).join('')}</select>`) : ''}
        ${field('date', L('Fecha', 'Date') + req, `<input id="ce-date" name="date" type="date" required min="${min}" max="${max}" value="${esc(v.date)}" aria-describedby="ce-date-hint ce-date-err">`,
          [weekdaysText(tour), L('Para reservar para hoy, escríbenos por WhatsApp.', 'To book for today, message us on WhatsApp.')].filter(Boolean).join(' · '))}
        ${field('people', (tour.mode === 'group' ? L('Pasajeros', 'Passengers') : L('Personas', 'People')) + req,
          `<input id="ce-people" name="people" type="number" inputmode="numeric" required min="${tour.minPeople}" max="${tour.maxPeople}" step="1" value="${v.people}" aria-describedby="ce-people-hint ce-people-err">`, esc(groupHint))}
        ${f.time ? field('time', (tour.id === 'shu' ? L('Hora de llegada del vuelo', 'Flight arrival time') : L('Hora preferida', 'Preferred time')) + (f.time === 'required' ? req : ''),
          `<input id="ce-time" name="time" type="time" ${f.time === 'required' ? 'required' : ''} value="${esc(v.time)}" aria-describedby="ce-time-err">`) : ''}
        ${f.flight ? field('flight', L('Número de vuelo', 'Flight number') + req, `<input id="ce-flight" name="flight" type="text" maxlength="20" autocomplete="off" required value="${esc(v.flight)}" aria-describedby="ce-flight-err">`) : ''}
        ${f.pickup ? field('pickup', (tour.id === 'shu' ? L('Dirección de destino en Medellín', 'Destination address in Medellín') : L('Dirección o lugar de recogida', 'Pickup address or place')) + (f.pickup === 'required' ? req : ''),
          `<input id="ce-pickup" name="pickup" type="text" maxlength="200" ${f.pickup === 'required' ? 'required' : ''} value="${esc(v.pickup)}" aria-describedby="ce-pickup-err">`,
          f.pickup === 'optional' ? L('Opcional: hotel o punto de encuentro. Lo confirmamos contigo.', 'Optional: hotel or meeting point. We will confirm it with you.') : '') : ''}
        ${field('notes', L('Notas para el equipo (opcional)', 'Notes for our team (optional)'), `<textarea id="ce-notes" name="notes" rows="2" maxlength="${LIMITS.maxText}" aria-describedby="ce-notes-err">${esc(v.notes)}</textarea>`)}
        ${tour.minAge ? `<div class="mt-field mt-check" data-field="ageConfirmed"><label><input type="checkbox" name="ageConfirmed" ${v.ageConfirmed ? 'checked' : ''}> ${esc(L(`Todas las personas tienen ${tour.minAge} años o más.`, `Everyone is aged ${tour.minAge} or older.`))}</label><p class="mt-hint">${esc(tx(tour.ageNote))}</p><p class="mt-error" aria-live="polite"></p></div>` : ''}
        <div class="mt-quote" aria-live="polite"></div>
      </div>
      <footer class="mt-dialog-foot">
        <button type="button" class="btn btn-ghost btn-sm" data-close>${L('Cancelar', 'Cancel')}</button>
        <button type="submit" class="btn btn-red btn-sm">${key ? L('Guardar cambios', 'Save changes') : L('Agregar al carrito', 'Add to cart')}</button>
      </footer>
    </form>`;
  const form = editor.querySelector('form');
  form.addEventListener('input', () => updateEditorQuote(form, false));
  form.addEventListener('change', () => updateEditorQuote(form, false));
  form.addEventListener('submit', e => { e.preventDefault(); submitEditor(form); });
  updateEditorQuote(form, false);
  showDialog(editor);
}

function readForm(form) {
  const data = new FormData(form);
  const tour = tourById(editing.tourId);
  const n = Number(data.get('people'));
  return {
    tourId: tour.id, variantId: data.get('variantId') || tour.variants[0].id,
    people: Number.isInteger(n) ? n : NaN, date: data.get('date') || '', time: data.get('time') || '',
    pickup: data.get('pickup') || '', flight: data.get('flight') || '', notes: data.get('notes') || '',
    ageConfirmed: data.get('ageConfirmed') === 'on'
  };
}

function showFieldError(form, fieldName, message) {
  form.querySelectorAll('.mt-error').forEach(n => { n.textContent = ''; });
  form.querySelectorAll('[aria-invalid]').forEach(n => n.removeAttribute('aria-invalid'));
  if (!fieldName) return;
  const wrap = form.querySelector(`[data-field="${fieldName}"]`);
  if (!wrap) return;
  wrap.querySelector('.mt-error').textContent = message;
  const input = wrap.querySelector('input, select, textarea');
  if (input) input.setAttribute('aria-invalid', 'true');
  return input;
}

function updateEditorQuote(form, showErrors) {
  const data = readForm(form);
  const box = form.querySelector('.mt-quote');
  const tour = tourById(data.tourId);
  let q = null, error = null;
  try { q = validateItem(data); } catch (e) { error = e; try { q = quoteItem(data); } catch { q = null; } }
  if (q) {
    box.innerHTML = `<dl class="mt-sum"><div><dt>${L('Precio total', 'Total price')}</dt><dd>${fmt(q.total)}</dd></div>
      <div class="is-deposit"><dt>${L('Anticipo en línea', 'Online deposit')}</dt><dd>${fmt(q.deposit)}</dd></div>
      <div><dt>${feeLabel()}</dt><dd>${fmt(q.serviceFee)}</dd></div>
      <div><dt>${L('Saldo el día del servicio', 'Balance on the day')}</dt><dd>${fmt(q.balance)}</dd></div></dl>
      ${q.rate.tier ? `<p class="mt-hint">${esc(L(`Tarifa para ${q.rate.tier.min}–${q.rate.tier.max} personas, por grupo.`, `Rate for ${q.rate.tier.min}–${q.rate.tier.max} people, per group.`))}</p>` : ''}`;
  } else if (error && error.code === 'GROUP_TOO_LARGE') {
    box.innerHTML = `<p class="mt-alert">${esc(tx(ERRORS.GROUP_TOO_LARGE))}</p><a class="btn btn-red btn-sm wa-quote" target="_blank" rel="noopener" href="${waLink(L(`¡Hola, Medallo Tour! 👋 Quiero cotizar ${tx(tour.name)} para ${data.people} personas.`, `Hi, Medallo Tour! 👋 I'd like a quote for ${tx(tour.name)} for ${data.people} people.`))}">${icons.wa}<span>${L('Cotizar por WhatsApp', 'Get a quote on WhatsApp')}</span></a>`;
  } else box.innerHTML = '';
  if (showErrors || (error && ['UNAVAILABLE_DAY', 'GROUP_TOO_LARGE'].includes(error.code))) {
    return showFieldError(form, error && error.field, error ? tx(ERRORS[error.code]) || error.code : '');
  }
  showFieldError(form, null);
  return null;
}

function submitEditor(form) {
  const data = readForm(form);
  try { validateItem(data); }
  catch (e) { const input = updateEditorQuote(form, true); if (input) input.focus(); return; }
  if (editing.key) {
    const i = items.findIndex(x => x.key === editing.key);
    if (i >= 0) items[i] = { ...data, key: editing.key };
  } else {
    if (items.length >= LIMITS.maxItems) { updateEditorQuote(form, false); form.querySelector('.mt-quote').insertAdjacentHTML('beforeend', `<p class="mt-alert">${esc(tx(ERRORS.CART_TOO_LARGE))}</p>`); return; }
    items.push({ ...data, key: uid() });
  }
  save();
  closeDialog(editor);
  announce(L('Servicio agregado al carrito.', 'Service added to cart.'));
  openPanel();
}

/* ---------------- Panel del carrito y pago ---------------- */

let busy = false;
let checkoutError = '';

function waLink(text) { return 'https://wa.me/' + WA_PHONE + '?text=' + encodeURIComponent(text); }

function summaryText() {
  const t = totals();
  const lines = items.map((item, n) => {
    const tour = tourById(item.tourId);
    const { q } = lineQuote(item);
    const variant = tour.variants.find(v => v.id === item.variantId);
    return `${n + 1}. ${tx(tour.name)}${tour.variants.length > 1 ? ' (' + tx(variant?.name) + ')' : ''} · ${formatDate(item.date, lang())} · ${item.people} ${L('pers.', 'ppl')}${q ? ' · ' + fmt(q.total) : ''}`;
  });
  return L('¡Hola, Medallo Tour! 👋 Vengo de su sitio web y quiero reservar:\n', 'Hi, Medallo Tour! 👋 I found you through your website and I would like to book:\n') +
    lines.join('\n') + '\n' + L('Total: ', 'Total: ') + fmt(t.total) + ' · ' + L('Anticipo: ', 'Deposit: ') + fmt(t.deposit);
}

function policyList() {
  return [
    L(`Ahora pagas el anticipo más una tasa de servicio del ${SERVICE_FEE_PERCENT}% sobre el anticipo. El saldo se paga el día del servicio, en efectivo o con datáfono.`, `You now pay the deposit plus a ${SERVICE_FEE_PERCENT}% service fee on the deposit. The balance is paid on the day of the service, in cash or by card terminal.`),
    L('Después del pago te pediremos los datos de cada viajero (nombre, nacionalidad, fecha de nacimiento y foto del pasaporte), que exigen las autoridades para operar los tours.', 'After payment we will ask for each traveler’s details (name, nationality, date of birth and passport photo), which the authorities require to run the tours.'),
    L('Tu reserva queda pendiente de confirmación: nuestro equipo revisa cada servicio y te escribe por WhatsApp para confirmarlo o coordinar ajustes.', 'Your booking stays pending until our team reviews each service and contacts you on WhatsApp to confirm it or arrange changes.'),
    L('Si no podemos confirmar un servicio, te ofrecemos otra fecha o la devolución de su anticipo.', 'If we cannot confirm a service, we will offer another date or a refund of its deposit.'),
    L('Si cancelas hasta 24 horas antes del servicio, te devolvemos su anticipo; con menos tiempo o si no te presentas, no se devuelve. La tasa de servicio no se devuelve, salvo que la ley lo exija.', 'If you cancel up to 24 hours before the service, we refund its deposit; with less notice or if you do not show up, it is not refunded. The service fee is not refunded unless the law requires it.'),
    L('Puedes cambiar la fecha sin costo hasta 48 horas antes, según la disponibilidad de los próximos tours.', 'You can change the date free of charge up to 48 hours before, subject to availability of upcoming tours.')
  ];
}

function renderPanel() {
  const t = totals();
  const invalid = items.map(lineQuote).some(r => !r.ok);
  const testBadge = config.paymentsEnabled && config.env === 'test'
    ? `<p class="mt-test">${L('Modo de pruebas: los pagos son simulados.', 'Test mode: payments are simulated.')}</p>` : '';
  panel.innerHTML = `
    <div class="mt-drawer-inner">
      <header class="mt-dialog-head">
        <h2 id="cpTitle">${L('Tu reserva', 'Your booking')}</h2>
        <button type="button" class="mt-close" data-close aria-label="${L('Cerrar carrito', 'Close cart')}">${icons.close}</button>
      </header>
      <div class="mt-dialog-body">
        ${testBadge}
        ${items.length === 0 ? `<p class="mt-empty">${L('Tu carrito está vacío. Agrega tours desde la sección Tours.', 'Your cart is empty. Add tours from the Tours section.')}</p>` : `
        <ul class="mt-lines">${items.map(item => {
          const tour = tourById(item.tourId);
          const r = lineQuote(item);
          const variant = tour.variants.find(v => v.id === item.variantId);
          return `<li class="mt-line${r.ok ? '' : ' is-invalid'}">
            <div class="mt-line-head"><strong>${esc(tx(tour.name))}</strong>${tour.variants.length > 1 ? `<span class="mt-chip">${esc(tx(variant?.name))}</span>` : ''}</div>
            <p class="mt-line-meta">${esc(formatDate(item.date, lang()))}${item.time ? ' · ' + esc(item.time) : ''} · ${item.people} ${tour.mode === 'group' ? L('pasajeros', 'passengers') : L('personas', 'people')}${tour.mode === 'group' ? ' · ' + L('precio por grupo', 'group price') : ''}</p>
            ${r.q ? `<dl class="mt-sum is-compact"><div><dt>${L('Total', 'Total')}</dt><dd>${fmt(r.q.total)}</dd></div><div class="is-deposit"><dt>${L('Anticipo', 'Deposit')}</dt><dd>${fmt(r.q.deposit)}</dd></div><div><dt>${L('Saldo', 'Balance')}</dt><dd>${fmt(r.q.balance)}</dd></div></dl>` : ''}
            ${r.ok ? '' : `<p class="mt-alert">${esc(tx(ERRORS[r.error.code]) || r.error.code)}</p>`}
            <div class="mt-line-actions">
              <button type="button" class="mt-link" data-edit="${item.key}">${L('Editar', 'Edit')}<span class="sr-only"> ${esc(tx(tour.name))}</span></button>
              <button type="button" class="mt-link is-danger" data-remove="${item.key}">${L('Eliminar', 'Remove')}<span class="sr-only"> ${esc(tx(tour.name))}</span></button>
            </div>
          </li>`;
        }).join('')}</ul>
        <dl class="mt-sum mt-total">
          <div><dt>${L('Precio total de los servicios', 'Total price of services')}</dt><dd>${fmt(t.total)}</dd></div>
          <div><dt>${L('Anticipo', 'Deposit')}</dt><dd>${fmt(t.deposit)}</dd></div>
          <div><dt>${feeLabel()}</dt><dd>${fmt(t.serviceFee)}</dd></div>
          <div class="is-deposit is-charge"><dt>${L('Total a pagar hoy', 'Total to pay today')}</dt><dd>${fmt(t.charge)}</dd></div>
          <div><dt>${L('Saldo presencial (el día del servicio)', 'Balance paid in person (on the day)')}</dt><dd>${fmt(t.balance)}</dd></div>
        </dl>
        ${config.paymentsEnabled ? `
        <form class="mt-form mt-checkout" novalidate>
          <h3>${L('Datos de contacto', 'Contact details')}</h3>
          <div class="mt-field" data-field="name"><label for="co-name">${L('Nombre completo', 'Full name')}<span class="mt-req" aria-hidden="true">*</span></label>
            <input id="co-name" name="name" type="text" autocomplete="name" required minlength="2" maxlength="80" aria-describedby="co-name-err"><p class="mt-error" id="co-name-err" aria-live="polite"></p></div>
          <div class="mt-field" data-field="phone"><label for="co-phone">${L('WhatsApp (con indicativo)', 'WhatsApp (with country code)')}<span class="mt-req" aria-hidden="true">*</span></label>
            <input id="co-phone" name="phone" type="tel" autocomplete="tel" required value="+57 " aria-describedby="co-phone-hint co-phone-err"><p class="mt-hint" id="co-phone-hint">${L('Te escribiremos aquí para confirmar tu reserva.', 'We will message you here to confirm your booking.')}</p><p class="mt-error" id="co-phone-err" aria-live="polite"></p></div>
          <div class="mt-policy"><p class="mt-h">${L('Condiciones de la reserva', 'Booking conditions')}</p><ul>${policyList().map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>
          <div class="mt-field mt-check" data-field="policy"><label><input type="checkbox" name="policy" required> <span>${L('Acepto los <a href="/terminos.html" target="_blank" rel="noopener">Términos y condiciones</a> y la <a href="/terminos.html#datos" target="_blank" rel="noopener">Política de tratamiento de datos</a>.', 'I accept the <a href="/terminos.html?lang=en" target="_blank" rel="noopener">Terms and conditions</a> and the <a href="/terminos.html?lang=en#datos" target="_blank" rel="noopener">Data protection policy</a>.')}</span></label><p class="mt-error" aria-live="polite"></p></div>
          <p class="mt-alert mt-checkout-error" role="alert">${esc(checkoutError)}</p>
          <button type="submit" class="btn btn-red btn-block" ${invalid || busy ? 'disabled' : ''}>${busy ? L('Preparando el pago…', 'Preparing payment…') : L('Pagar ', 'Pay ') + fmt(t.charge)}</button>
          <p class="mt-hint mt-center">${L('Serás redirigido al pago seguro de Bold.', 'You will be redirected to Bold’s secure checkout.')}</p>
        </form>` : `
        <p class="mt-note">${L('El pago en línea aún no está disponible. Envíanos tu selección por WhatsApp y te ayudamos a reservar.', 'Online payment is not available yet. Send us your selection on WhatsApp and we will help you book.')}</p>`}
        <a class="btn btn-ghost btn-block mt-wa" target="_blank" rel="noopener" href="${waLink(summaryText())}">${icons.wa}<span>${L('Enviar selección por WhatsApp', 'Send selection on WhatsApp')}</span></a>`}
      </div>
    </div>`;
  const form = panel.querySelector('.mt-checkout');
  if (form) form.addEventListener('submit', e => { e.preventDefault(); checkout(form); });
}

function openPanel() { checkoutError = ''; renderPanel(); showDialog(panel); }

panel.addEventListener('click', e => {
  const edit = e.target.closest('[data-edit]');
  const remove = e.target.closest('[data-remove]');
  if (edit) { const item = items.find(i => i.key === edit.dataset.edit); if (item) { closeDialog(panel); openEditor(item.tourId, item.key); } }
  if (remove) {
    items = items.filter(i => i.key !== remove.dataset.remove);
    save(); renderPanel();
    announce(L('Servicio eliminado.', 'Service removed.'));
    (panel.querySelector('[data-remove]') || panel.querySelector('[data-close]')).focus();
  }
});

const ERROR_TEXT = {
  PRICE_CHANGED: ['Las tarifas cambiaron. Revisa los nuevos importes antes de pagar.', 'Rates have changed. Please review the new amounts before paying.'],
  POLICY_CHANGED: ['Las condiciones de reserva se actualizaron. Revísalas y acéptalas de nuevo.', 'The booking conditions were updated. Please review and accept them again.'],
  PAYMENTS_DISABLED: ['El pago en línea no está disponible en este momento. Escríbenos por WhatsApp.', 'Online payment is not available right now. Message us on WhatsApp.'],
  TOO_MANY_REQUESTS: ['Demasiados intentos. Espera unos minutos.', 'Too many attempts. Please wait a few minutes.'],
  PAYMENT_LINK_FAILED: ['No pudimos preparar el pago. Escríbenos por WhatsApp.', 'We could not prepare the payment. Message us on WhatsApp.'],
  IDEMPOTENCY_CONFLICT: ['Tu carrito cambió. Intenta de nuevo.', 'Your cart changed. Please try again.']
};
const errorText = code => { const m = ERROR_TEXT[code]; return m ? L(m[0], m[1]) : L('No pudimos conectar con el servidor. Intenta de nuevo; no se hará un cobro doble.', 'We could not reach the server. Please try again; you will not be charged twice.'); };

async function checkout(form) {
  if (busy) return;
  const data = new FormData(form);
  const name = String(data.get('name') || '').trim();
  const phone = String(data.get('phone') || '').trim();
  const digits = phone.replace(/\D/g, '');
  let bad = null;
  if (name.length < 2) bad = ['name', L('Escribe tu nombre.', 'Enter your name.')];
  else if (digits.length < 7 || digits.length > 15) bad = ['phone', L('Escribe un número de WhatsApp válido.', 'Enter a valid WhatsApp number.')];
  else if (!data.get('policy')) bad = ['policy', L('Debes aceptar las condiciones.', 'You must accept the conditions.')];
  form.querySelectorAll('.mt-error').forEach(n => { n.textContent = ''; });
  if (bad) { const w = form.querySelector(`[data-field="${bad[0]}"]`); w.querySelector('.mt-error').textContent = bad[1]; w.querySelector('input').focus(); return; }

  const t = totals();
  const payloadItems = items.map(i => ({ tourId: i.tourId, variantId: i.variantId, people: i.people, date: i.date, time: i.time || '', pickup: i.pickup || '', flight: i.flight || '', notes: i.notes || '', ageConfirmed: Boolean(i.ageConfirmed) }));
  const signature = JSON.stringify([payloadItems, name, phone, lang()]);
  // Misma llave y token para reintentos del mismo carrito: evita órdenes y cobros duplicados.
  let pending = store.get('sessionStorage', PENDING_KEY, null);
  if (!pending || pending.signature !== signature) pending = { signature, idempotencyKey: randomToken().slice(0, 32), accessToken: randomToken() };
  store.set('sessionStorage', PENDING_KEY, pending);

  busy = true; checkoutError = '';
  const name0 = name, phone0 = phone;
  renderPanel();
  const restore = () => { const f = panel.querySelector('.mt-checkout'); if (f) { f.name.value = name0; f.phone.value = phone0; f.policy.checked = true; } };
  restore();
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const res = await fetch('/api/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idempotencyKey: pending.idempotencyKey, accessToken: pending.accessToken, lang: lang(),
          customer: { name, phone }, acceptPolicy: true, policyVersion: config.policyVersion,
          expected: { total: t.total, deposit: t.deposit, charge: t.charge }, items: payloadItems })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.orderId) {
        const orders = store.get('localStorage', ORDERS_KEY, {});
        orders[body.orderId] = { token: pending.accessToken, reference: body.reference, at: Date.now() };
        store.set('localStorage', ORDERS_KEY, orders);
        const state = body.payment && body.payment.state;
        if (state === 'in_progress') { await new Promise(r => setTimeout(r, 2000)); continue; }
        if (state === 'redirect') {
          // El carrito se conserva hasta que el pago se confirme (lo vacía pedido.html);
          // si el cliente vuelve atrás, el mismo carrito reutiliza la orden y el link.
          window.location.assign(body.payment.url);
          return;
        }
        window.location.assign('/pedido.html#' + body.orderId + '.' + pending.accessToken);
        return;
      }
      if (body.error === 'PRICE_CHANGED' && body.quote) { checkoutError = errorText('PRICE_CHANGED'); break; }
      if (body.error === 'INVALID_ITEM') {
        checkoutError = L('Revisa el servicio ', 'Check service ') + ((body.index ?? -1) + 1) + ': ' + (tx(ERRORS[body.reason]) || body.reason);
        break;
      }
      if (body.error === 'POLICY_CHANGED') { config.policyVersion = body.policyVersion; checkoutError = errorText('POLICY_CHANGED'); break; }
      if (res.status === 503 && body.error === 'PAYMENT_LINK_UNCERTAIN' && attempt < 2) { await new Promise(r => setTimeout(r, 1500)); continue; }
      checkoutError = errorText(body.error); break;
    }
  } catch { checkoutError = errorText(''); }
  busy = false;
  renderPanel();
  restore();
}

/* ---------------- Diálogos ---------------- */

let opener = null;
function showDialog(d) {
  if (!d.open) { opener = document.activeElement; d.showModal(); document.body.classList.add('modal-open'); }
  const first = d.querySelector('input, select, textarea, button:not([data-close])');
  if (first) first.focus();
}
function closeDialog(d) { if (d.open) d.close(); }
for (const d of [editor, panel]) {
  d.addEventListener('close', () => {
    if (!editor.open && !panel.open && !document.querySelector('.tour-modal.is-open')) document.body.classList.remove('modal-open');
    if (opener && opener.isConnected && !editor.open && !panel.open) opener.focus();
  });
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) closeDialog(d); });
}

/* ---------------- Arranque ---------------- */

document.addEventListener('click', e => {
  const add = e.target.closest('[data-add-cart]');
  if (!add) return;
  const modal = document.querySelector('.tour-modal.is-open [data-close]');
  if (modal) modal.click();
  openEditor(add.getAttribute('data-add-cart'));
});
headerBtn.addEventListener('click', openPanel);

function rerender() {
  decorateCards();
  renderBadge();
  if (panel.open && !busy) renderPanel();
  if (editor.open && editing) { const form = editor.querySelector('form'); const data = readForm(form); openEditor(editing.tourId, editing.key); if (!editing.key) Object.entries(data).forEach(([k, v]) => { const i = editor.querySelector(`[name="${k}"]`); if (i) { if (i.type === 'checkbox') i.checked = v; else i.value = v; } }); }
}

// API pública para el modal "Ver detalles" (js/main.js).
window.MTCart = { isBookable: id => Boolean(tourById(id)?.bookable), add: id => openEditor(id), label: () => L('Agregar al carrito', 'Add to cart') };

function init() {
  load();
  const actions = document.querySelector('.header-actions');
  if (actions) actions.insertBefore(headerBtn, document.getElementById('navToggle'));
  document.body.append(editor, panel, live);
  decorateCards();
  renderBadge();
  new MutationObserver(rerender).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  fetch('/api/config', { headers: { Accept: 'application/json' } })
    .then(r => (r.ok ? r.json() : null))
    .then(c => { if (c) config = c; if (panel.open && !busy) renderPanel(); })
    .catch(() => { /* sitio estático sin servidor: queda WhatsApp */ });
  if (location.hash === '#carrito') openPanel();
}
init();
