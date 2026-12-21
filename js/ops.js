// Panel privado de operación. Todas las acciones se validan en el servidor
// (sesión, rol, versión de la orden) y quedan en el historial con su responsable.
import { money, formatDate, SERVICE_FEE_PERCENT } from './catalog.js';
import { countryName } from './countries.js';
import { setupPage } from './page.js';

const root = document.getElementById('opsRoot');
const userBox = document.getElementById('opsUser');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => money(n || 0, 'es');
const when = ms => (ms ? new Date(ms).toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }) : '—');
setupPage(() => {}, 'es');
document.documentElement.lang = 'es';

const LABEL = {
  awaiting_payment: 'Sin pagar', payment_processing: 'Pago en proceso', paid_pending_review: 'Anticipo recibido · Pendiente de revisión',
  adjustment: 'Requiere ajuste', confirmed: 'Confirmada', cancelled: 'Cancelada', voided: 'Pago anulado',
  pending: 'Pendiente', processing: 'En proceso', paid: 'Pagado',
  pending_review: 'Pendiente de revisión', partial: 'Parcial', collected: 'Cobrado', not_applicable: 'No aplica',
  none: 'Sin devolución', review: 'Devolución por decidir', refunded: 'Devuelto', not_refunded: 'No se devuelve',
  creating: 'Creando', active: 'Activo', rejected: 'Rechazado', expired: 'Vencido', superseded: 'Reemplazado', failed: 'Falló', uncertain: 'Incierto',
  duplicate_payment: 'Pago duplicado: revisar devolución', payment_mismatch: 'Datos de pago no coinciden', deposit_voided: 'Anticipo anulado en Bold'
};
const ACTIONS = {
  confirm_item: 'Confirmar servicio', adjust_item: 'Requiere ajuste', cancel_item: 'Cancelar servicio',
  record_balance: 'Registrar saldo cobrado', record_refund: 'Registrar devolución realizada', decline_refund: 'Decidir no devolver',
  traveler_saved: 'Cliente guardó datos de viajero', passport_viewed: 'Vio foto de pasaporte', passports_purged: 'Borró fotos de pasaportes',
  order_created: 'Orden creada', deposit_paid: 'Anticipo pagado', note: 'Nota'
};
const age = born => { const b = new Date(born + 'T12:00:00Z'), n = new Date(); let a = n.getUTCFullYear() - b.getUTCFullYear(); if (n < new Date(Date.UTC(n.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()))) a--; return a; };
const lab = k => LABEL[k] || k;

let session = null, filter = 'review', list = [], detail = null, message = '';

async function api(path, body) {
  const res = await fetch(path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' }
    : { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.endsWith('/login')) { session = null; renderLogin(); throw new Error('LOGIN_REQUIRED'); }
  if (!res.ok) { const e = new Error(data.error || 'ERROR'); e.data = data; throw e; }
  return data;
}

function renderLogin(err = '') {
  userBox.textContent = '';
  root.innerHTML = `<form class="mt-form ops-login" novalidate>
    <h1 class="section-title">Operación</h1>
    <div class="mt-field"><label for="u">Usuario</label><input id="u" name="user" autocomplete="username" required></div>
    <div class="mt-field"><label for="p">Contraseña</label><input id="p" name="password" type="password" autocomplete="current-password" required></div>
    <p class="mt-alert" role="alert">${esc(err)}</p>
    <button class="btn btn-red btn-block" type="submit">Entrar</button></form>`;
  root.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    try { await api('/api/admin/login', { user: f.get('user'), password: f.get('password') }); await start(); }
    catch (error) { renderLogin({ INVALID_CREDENTIALS: 'Usuario o contraseña incorrectos.', TOO_MANY_REQUESTS: 'Demasiados intentos. Espera 15 minutos.', ADMIN_DISABLED: 'El acceso de operación no está configurado.' }[error.message] || 'No se pudo iniciar sesión.'); }
  });
  root.querySelector('#u').focus();
}

function renderShell() {
  userBox.innerHTML = `${esc(session.user)} · ${session.role === 'operator' ? 'operador' : 'solo lectura'} <button type="button" class="mt-link" id="logout">Salir</button>`;
  userBox.querySelector('#logout').onclick = async () => { await api('/api/admin/logout', {}).catch(() => {}); session = null; renderLogin(); };
  const filters = { review: 'Por revisar', unpaid: 'Sin pagar', flags: 'Alertas', paid: 'Pagadas', all: 'Todas' };
  root.innerHTML = `
    ${session.env === 'test' ? '<p class="mt-test">Ambiente de PRUEBAS de Bold: los pagos son simulados.</p>' : ''}
    ${!session.paymentsEnabled ? `<p class="mt-alert">Pagos en línea deshabilitados. Falta: ${esc(session.missing.join(', ') || 'PAYMENTS_ENABLED=true')}</p>` : ''}
    <div class="ops-grid">
      <section class="ops-list" aria-label="Órdenes">
        <div class="ops-filters" role="group" aria-label="Filtro">${Object.entries(filters).map(([k, v]) => `<button type="button" class="mt-chip-btn ${k === filter ? 'is-active' : ''}" aria-pressed="${k === filter}" data-filter="${k}">${v}</button>`).join('')}
          <button type="button" class="mt-link" data-refresh>Actualizar</button></div>
        <ul>${list.length ? list.map(o => `<li><button type="button" class="ops-row ${detail && detail.id === o.id ? 'is-active' : ''}" data-open="${o.id}">
          <strong>${esc(o.reference)}</strong><span>${esc(o.customerName)}</span>
          <span class="mt-chip is-${o.status}">${esc(lab(o.status))}</span>${o.flags.length ? '<span class="mt-chip is-bad">Alerta</span>' : ''}
          ${o.depositStatus === 'paid' && o.travelers.required ? `<span class="mt-chip ${o.travelers.complete < o.travelers.required ? 'is-pending_review' : 'is-confirmed'}">Viajeros ${o.travelers.complete}/${o.travelers.required}</span>` : ''}
          <small>${esc(formatDate(o.firstDate))} · ${o.items.length} servicio(s) · anticipo ${fmt(o.deposit)}</small></button></li>`).join('') : '<li class="mt-empty">Sin órdenes en este filtro.</li>'}</ul>
      </section>
      <section class="ops-detail" aria-label="Detalle">${detail ? detailHtml() : '<p class="mt-empty">Selecciona una orden.</p>'}</section>
    </div>`;
}

function itemForm(item) {
  if (session.role !== 'operator') return '';
  const options = [];
  const paid = detail.depositStatus === 'paid';
  if (paid && ['pending_review', 'adjustment'].includes(item.bookingStatus)) options.push('confirm_item');
  if (item.bookingStatus !== 'cancelled') options.push('adjust_item', 'cancel_item');
  if (paid && item.bookingStatus !== 'cancelled' && item.balanceCollected < item.balance) options.push('record_balance');
  if ((paid || detail.depositStatus === 'voided') && item.refundAmount < item.deposit + item.serviceFee) options.push('record_refund');
  if (item.refundStatus === 'review') options.push('decline_refund');
  if (!options.length) return '';
  return `<form class="ops-action" data-item="${item.id}">
    <label>Acción <select name="action">${options.map(a => `<option value="${a}">${ACTIONS[a]}</option>`).join('')}</select></label>
    <label class="ops-amount">Monto COP <input name="amount" type="number" min="1" step="1" inputmode="numeric"></label>
    <label class="ops-method">Medio <select name="method"></select></label>
    <label class="ops-note">Nota <input name="note" maxlength="500" placeholder="Obligatoria para ajustes, cancelaciones y devoluciones"></label>
    <button class="btn btn-red btn-sm" type="submit">Guardar</button></form>`;
}

function travelersHtml(d) {
  const t = d.travelers;
  if (!t || (!t.required && !t.list.length)) return '';
  const missing = t.required - t.complete;
  const rows = t.list.map(x => `<tr><td>${x.position + 1}</td><td>${esc(x.name)}</td><td>${esc(countryName(x.nationality, 'es'))} (${esc(x.nationality)})</td>
    <td>${esc(formatDate(x.birthDate))} · ${age(x.birthDate)} años</td>
    <td>${x.hasPhoto ? (session.role === 'operator' ? `<a class="mt-link" target="_blank" rel="noopener" href="/api/admin/passport?order=${encodeURIComponent(d.id)}&n=${x.position}">Ver pasaporte</a>` : 'Recibida') : 'Sin foto'}</td></tr>`).join('');
  return `<h3 class="ops-h">Viajeros <span class="mt-chip ${missing > 0 ? 'is-pending_review' : 'is-confirmed'}">${t.complete} de ${t.required} completos</span></h3>
    ${missing > 0 && d.depositStatus === 'paid' ? `<p class="mt-alert">Faltan los datos de ${missing} viajero(s). El cliente los completa desde su enlace privado.</p>` : ''}
    ${rows ? `<div class="tm-table-wrap"><table class="tm-table"><thead><tr><th>#</th><th>Nombre</th><th>Nacionalidad</th><th>Nacimiento</th><th>Pasaporte</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="mt-hint">Cada vez que alguien abre un pasaporte queda registrado en el historial.</p>
    ${session.role === 'operator' && t.list.some(x => x.hasPhoto) ? `<form class="ops-action" data-purge><label class="ops-note">Motivo <input name="note" maxlength="500" placeholder="Ej.: servicio prestado"></label><button class="btn btn-ghost btn-sm" type="submit">Borrar fotos de pasaportes</button></form>` : ''}` : ''}`;
}

function detailHtml() {
  const d = detail;
  const phone = d.customerPhone.replace(/\D/g, '');
  return `
    <header class="ops-head"><div><p class="kicker">${esc(d.reference)} · ${esc(d.env)}</p><h2>${esc(d.customerName)}</h2>
      <p><a class="mt-link" target="_blank" rel="noopener" href="https://wa.me/${esc(phone)}">${esc(d.customerPhone)}</a> · creada ${when(d.createdAt)} · idioma ${esc(d.lang)}</p></div>
      <span class="mt-chip is-${d.status}">${esc(lab(d.status))}</span></header>
    ${message ? `<p class="mt-alert" role="alert">${esc(message)}</p>` : ''}
    ${d.flags.map(f => `<p class="mt-alert">⚠ ${esc(lab(f))}</p>`).join('')}
    <dl class="mt-sum mt-total"><div><dt>Total servicios</dt><dd>${fmt(d.total)}</dd></div>
      <div><dt>Anticipo</dt><dd>${fmt(d.deposit)}</dd></div>
      <div><dt>Tasa de servicio (${SERVICE_FEE_PERCENT}%)</dt><dd>${fmt(d.serviceFee)}</dd></div>
      <div class="is-deposit is-charge"><dt>Cobrado en Bold · ${esc(lab(d.depositStatus))}${d.paidAt ? ' ' + when(d.paidAt) : ''}</dt><dd>${fmt(d.charge)}</dd></div>
      <div><dt>Saldo presencial</dt><dd>${fmt(d.balance)}</dd></div></dl>
    ${travelersHtml(d)}
    ${session.role === 'operator' ? '<button type="button" class="btn btn-ghost btn-sm" data-sync>Consultar pago en Bold</button>' : ''}
    <h3 class="ops-h">Servicios</h3>
    <ul class="mt-lines">${d.items.map(i => `<li class="mt-line">
      <div class="mt-line-head"><strong>${esc(i.tourName.es)}</strong><span class="mt-chip">${esc(i.variantName.es)}</span><span class="mt-chip is-${i.bookingStatus}">${esc(lab(i.bookingStatus))}</span></div>
      <p class="mt-line-meta">${esc(formatDate(i.date))}${i.time ? ' · ' + esc(i.time) : ''} · ${i.people} pers. · proveedor ${esc(i.rate.provider || '—')}${i.rate.tier ? ` · tarifa ${i.rate.tier.min}–${i.rate.tier.max}` : ''} · catálogo ${esc(i.rate.catalogVersion)}</p>
      ${i.pickup ? `<p class="mt-line-meta">Recogida/destino: ${esc(i.pickup)}</p>` : ''}${i.flight ? `<p class="mt-line-meta">Vuelo: ${esc(i.flight)}</p>` : ''}${i.notes ? `<p class="mt-line-meta">Notas: ${esc(i.notes)}</p>` : ''}
      <dl class="mt-sum is-compact"><div><dt>Total</dt><dd>${fmt(i.total)}</dd></div><div class="is-deposit"><dt>Anticipo</dt><dd>${fmt(i.deposit)}</dd></div><div><dt>Saldo</dt><dd>${fmt(i.balance)}</dd></div></dl>
      <p class="mt-line-meta">Saldo: <strong>${esc(lab(i.balanceStatus))}</strong> (${fmt(i.balanceCollected)} de ${fmt(i.balance)}) · Devolución: <strong>${esc(lab(i.refundStatus))}</strong>${i.refundAmount ? ' ' + fmt(i.refundAmount) : ''}</p>
      ${itemForm(i)}</li>`).join('')}</ul>
    ${session.role === 'operator' ? `<form class="ops-action" data-note><label class="ops-note">Nota de la orden <input name="note" maxlength="500"></label><button class="btn btn-ghost btn-sm" type="submit">Agregar nota</button></form>` : ''}
    <h3 class="ops-h">Intentos de pago (Bold)</h3>
    <div class="tm-table-wrap"><table class="tm-table"><thead><tr><th>#</th><th>Referencia</th><th>Estado</th><th>Monto</th><th>Link / pago</th><th>Vence</th></tr></thead><tbody>
      ${d.attempts.map(a => `<tr><td>${a.seq}</td><td>${esc(a.reference)}</td><td>${esc(lab(a.status))}${a.paid ? ' ✓' : ''}${a.lastResult ? `<br><small>${esc(a.lastResult)}</small>` : ''}</td><td>${fmt(a.amount)}</td><td>${esc(a.link || '—')}<br><small>${esc(a.paymentId || '')}</small></td><td>${when(a.expiresAt)}</td></tr>`).join('') || '<tr><td colspan="6">Sin intentos</td></tr>'}</tbody></table></div>
    <h3 class="ops-h">Notificaciones de pago</h3>
    <div class="tm-table-wrap"><table class="tm-table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Origen</th><th>Resultado</th><th>Monto</th></tr></thead><tbody>
      ${d.events.map(e => `<tr><td>${when(e.createdAt)}</td><td>${esc(e.type)}</td><td>${esc(e.source)}</td><td>${esc(e.outcome)}</td><td>${e.amount == null ? '—' : fmt(e.amount)}</td></tr>`).join('') || '<tr><td colspan="5">Sin notificaciones</td></tr>'}</tbody></table></div>
    <h3 class="ops-h">Historial</h3>
    <ol class="ops-log">${d.log.map(l => `<li><time>${when(l.createdAt)}</time> <strong>${esc(l.actor)}</strong> · ${esc(ACTIONS[l.action] || l.action)}${l.itemId ? ' · ' + esc((d.items.find(i => i.id === l.itemId) || {}).tourName?.es || '') : ''}
      <small>${esc(Object.entries(l.details).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · '))}</small></li>`).join('')}</ol>`;
}

function wireForms() {
  root.querySelectorAll('.ops-action[data-item]').forEach(form => {
    const action = form.elements.action, method = form.elements.method;
    const sync = () => {
      const a = action.value;
      const needsAmount = a === 'record_balance' || a === 'record_refund';
      form.querySelector('.ops-amount').hidden = !needsAmount;
      form.querySelector('.ops-method').hidden = !needsAmount;
      method.innerHTML = a === 'record_balance' ? '<option value="cash">Efectivo</option><option value="card_terminal">Datáfono</option>'
        : '<option value="bold">Bold</option><option value="transfer">Transferencia</option><option value="cash">Efectivo</option><option value="other">Otro</option>';
      const item = detail.items.find(i => i.id === form.dataset.item);
      // Devolución sugerida: el anticipo. La tasa de servicio se agrega a mano si corresponde.
      form.elements.amount.value = a === 'record_balance' ? item.balance - item.balanceCollected : a === 'record_refund' ? Math.max(0, item.deposit - item.refundAmount) || (item.deposit + item.serviceFee - item.refundAmount) : '';
      form.elements.amount.max = a === 'record_refund' ? item.deposit + item.serviceFee - item.refundAmount : '';
    };
    action.addEventListener('change', sync); sync();
    form.addEventListener('submit', e => {
      e.preventDefault();
      const f = form.elements;
      const body = { orderId: detail.id, itemId: form.dataset.item, action: f.action.value, expectedVersion: detail.version, note: f.note.value };
      if (!form.querySelector('.ops-amount').hidden) { body.amount = Number(f.amount.value); body.method = f.method.value; }
      act(body);
    });
  });
  const purge = root.querySelector('.ops-action[data-purge]');
  if (purge) purge.addEventListener('submit', e => { e.preventDefault(); act({ orderId: detail.id, action: 'purge_passports', expectedVersion: detail.version, note: purge.elements.note.value }); });
  const note = root.querySelector('.ops-action[data-note]');
  if (note) note.addEventListener('submit', e => { e.preventDefault(); act({ orderId: detail.id, action: 'add_note', expectedVersion: detail.version, note: note.elements.note.value }); });
}

const ERR = { VERSION_CONFLICT: 'Otra persona actualizó esta orden. Se recargó; revisa y vuelve a intentar.', NOTE_REQUIRED: 'Escribe una nota (mínimo 3 caracteres).',
  AMOUNT_EXCEEDS_PENDING: 'El monto supera lo pendiente.', INVALID_AMOUNT: 'Monto inválido.', DEPOSIT_NOT_PAID: 'El anticipo no está pagado.', FORBIDDEN: 'Tu usuario es de solo lectura.',
  INVALID_TRANSITION: 'Esa acción no aplica al estado actual.', ITEM_CANCELLED: 'El servicio está cancelado.' };

async function act(body) {
  message = '';
  try { detail = await api('/api/admin/action', body); }
  catch (error) {
    if (error.message === 'LOGIN_REQUIRED') return;
    message = ERR[error.message] || 'No se pudo guardar: ' + error.message;
    detail = await api('/api/admin/order?id=' + body.orderId).catch(() => detail);
  }
  await refreshList(false);
}

async function refreshList(reload = true) {
  list = (await api('/api/admin/orders?filter=' + filter)).orders;
  if (reload && detail) detail = await api('/api/admin/order?id=' + detail.id).catch(() => null);
  renderShell(); wireForms();
}

root.addEventListener('click', async e => {
  const t = e.target.closest('[data-filter],[data-open],[data-refresh],[data-sync]');
  if (!t) return;
  try {
    if (t.dataset.filter) { filter = t.dataset.filter; await refreshList(false); }
    else if (t.dataset.open) { message = ''; detail = await api('/api/admin/order?id=' + t.dataset.open); renderShell(); wireForms(); root.querySelector('.ops-detail').scrollIntoView({ block: 'start' }); }
    else if ('refresh' in t.dataset) await refreshList();
    else if ('sync' in t.dataset) { t.disabled = true; detail = await api('/api/admin/action', { orderId: detail.id, action: 'sync_payment' }); await refreshList(false); }
  } catch (error) { if (error.message !== 'LOGIN_REQUIRED') { message = 'Error: ' + error.message; renderShell(); wireForms(); } }
});

async function start() {
  try { session = await api('/api/admin/session'); }
  catch (error) { if (error.message === 'ADMIN_DISABLED') renderLogin('El acceso de operación no está configurado en el servidor.'); return; }
  await refreshList(false);
}
start();
