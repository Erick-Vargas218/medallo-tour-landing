// Comprobante de la reserva en PDF (ES/EN). Lo genera el servidor a partir de
// los datos guardados; nunca dice "confirmada" si operación no la confirmó.
// No incluye fotos ni fechas de nacimiento de los viajeros.
import fs from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { money, formatDate, SERVICE_FEE_PERCENT } from '../../js/catalog.js';
import { countryName } from '../../js/countries.js';

const INK = rgb(0.075, 0.07, 0.063);
const MUTED = rgb(0.38, 0.36, 0.33);
const LINE = rgb(0.85, 0.83, 0.79);
const YELLOW = rgb(0.988, 0.82, 0.086);
const RED = rgb(0.808, 0.067, 0.149);
const GREEN = rgb(0.11, 0.49, 0.26);
const WA = '+57 324 647 8239';

let logoBytes;
try { logoBytes = fs.readFileSync(new URL('../../assets/img/logo-round.png', import.meta.url)); } catch { logoBytes = null; }

const TEXT = {
  es: {
    title: 'Comprobante de reserva', ref: 'Reserva', issued: 'Emitido', customer: 'Cliente', whatsapp: 'WhatsApp',
    status: {
      paid_pending_review: 'Anticipo recibido · Pendiente de confirmación',
      adjustment: 'Anticipo recibido · Requiere un ajuste',
      confirmed: 'Reserva confirmada',
      cancelled: 'Reserva cancelada', voided: 'Pago anulado'
    },
    statusNote: {
      paid_pending_review: 'Recibimos tu anticipo. Nuestro equipo revisa cada servicio y te confirma por WhatsApp.',
      adjustment: 'Te contactaremos por WhatsApp para coordinar un cambio en tu reserva.',
      confirmed: 'Nuestro equipo confirmó tus servicios. El saldo se paga el día del servicio.',
      cancelled: 'Escríbenos por WhatsApp si tienes preguntas sobre esta reserva.', voided: 'Escríbenos por WhatsApp.'
    },
    item: { pending_review: 'Pendiente de confirmación', confirmed: 'Confirmado', adjustment: 'Requiere ajuste', cancelled: 'Cancelado' },
    services: 'Servicios', people: 'personas', passengers: 'pasajeros', pickup: 'Recogida', flight: 'Vuelo',
    total: 'Total', deposit: 'Anticipo', balance: 'Saldo',
    sumTotal: 'Precio total de los servicios', sumDeposit: 'Anticipo', sumFee: `Tasa de servicio (${SERVICE_FEE_PERCENT}% del anticipo)`,
    sumPaid: 'Pagado en línea', sumBalance: 'Saldo a pagar el día del servicio (efectivo o datáfono)',
    payment: 'Pago', paidAt: 'Fecha del pago', boldRef: 'Referencia Bold',
    travelers: 'Viajeros', travelersMissing: n => `Faltan los datos de ${n} viajero(s). Complétalos en el enlace privado de tu reserva.`,
    footer: 'Este comprobante resume tu reserva. La confirmación de cada servicio la hace nuestro equipo.',
    terms: 'Condiciones aplicadas', test: 'MODO DE PRUEBAS · Pago simulado, sin validez comercial'
  },
  en: {
    title: 'Booking voucher', ref: 'Booking', issued: 'Issued', customer: 'Customer', whatsapp: 'WhatsApp',
    status: {
      paid_pending_review: 'Deposit received · Pending confirmation',
      adjustment: 'Deposit received · A change is needed',
      confirmed: 'Booking confirmed',
      cancelled: 'Booking cancelled', voided: 'Payment voided'
    },
    statusNote: {
      paid_pending_review: 'We received your deposit. Our team reviews each service and confirms it on WhatsApp.',
      adjustment: 'We will contact you on WhatsApp to arrange a change to your booking.',
      confirmed: 'Our team confirmed your services. The balance is paid on the day of the service.',
      cancelled: 'Message us on WhatsApp if you have questions about this booking.', voided: 'Please message us on WhatsApp.'
    },
    item: { pending_review: 'Pending confirmation', confirmed: 'Confirmed', adjustment: 'Needs a change', cancelled: 'Cancelled' },
    services: 'Services', people: 'people', passengers: 'passengers', pickup: 'Pickup', flight: 'Flight',
    total: 'Total', deposit: 'Deposit', balance: 'Balance',
    sumTotal: 'Total price of services', sumDeposit: 'Deposit', sumFee: `Service fee (${SERVICE_FEE_PERCENT}% of the deposit)`,
    sumPaid: 'Paid online', sumBalance: 'Balance due on the day of the service (cash or card terminal)',
    payment: 'Payment', paidAt: 'Payment date', boldRef: 'Bold reference',
    travelers: 'Travelers', travelersMissing: n => `Details for ${n} traveler(s) are missing. Complete them through your booking's private link.`,
    footer: 'This voucher summarizes your booking. Each service is confirmed by our team.',
    terms: 'Conditions applied', test: 'TEST MODE · Simulated payment, not commercially valid'
  }
};

// Las fuentes estándar del PDF solo cubren Latin-1 (WinAnsi): se reemplaza lo demás.
const safe = s => String(s ?? '').normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^ -~ -ÿ·]/g, '?');

export async function orderPdf({ order, items, travelers, paidAttempt, lang = 'es', now = Date.now() }) {
  const T = TEXT[lang === 'en' ? 'en' : 'es'];
  const L = lang === 'en' ? 'en' : 'es';
  const fmt = n => money(n, L);
  const doc = await PDFDocument.create();
  doc.setTitle(`${T.title} ${order.reference}`);
  doc.setAuthor('Medallo Tour');
  doc.setCreator('medallotour.com');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = logoBytes ? await doc.embedPng(logoBytes).catch(() => null) : null;

  const W = 595.28, H = 841.89, M = 48, CW = W - 2 * M;
  let page, y;

  const width = (text, f, size) => f.widthOfTextAtSize(safe(text), size);
  const wrap = (text, f, size, max) => {
    const words = safe(text).split(' ');
    const lines = []; let line = '';
    for (const w of words) {
      const next = line ? line + ' ' + w : w;
      if (f.widthOfTextAtSize(next, size) <= max) line = next;
      else { if (line) lines.push(line); line = w; }
    }
    if (line) lines.push(line);
    return lines;
  };
  const newPage = () => {
    page = doc.addPage([W, H]);
    page.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: YELLOW });
    y = H - M;
  };
  const ensure = h => { if (y - h < M + 30) newPage(); };
  const text = (s, x, size = 10, f = font, color = INK) => page.drawText(safe(s), { x, y, size, font: f, color });
  const para = (s, size = 10, f = font, color = INK, x = M, max = CW, gap = 4) => {
    for (const line of wrap(s, f, size, max)) { ensure(size + gap); text(line, x, size, f, color); y -= size + gap; }
  };
  const rule = () => { page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE }); y -= 14; };
  const right = (s, size, f, color = INK) => page.drawText(safe(s), { x: W - M - width(s, f, size), y, size, font: f, color });

  newPage();
  // Encabezado
  if (logo) page.drawImage(logo, { x: M, y: y - 44, width: 48, height: 48 });
  const hx = logo ? M + 60 : M;
  y -= 14; text('MEDALLO TOUR', hx, 18, bold);
  y -= 18; text(T.title, hx, 12, font, MUTED);
  y += 32; right(`${T.ref} ${order.reference}`, 12, bold);
  y -= 16; right(`${T.issued}: ${new Date(now).toLocaleString(L === 'en' ? 'en-US' : 'es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' })}`, 9, font, MUTED);
  y -= 48;

  if (order.env === 'test') {
    page.drawRectangle({ x: M, y: y - 6, width: CW, height: 20, color: YELLOW });
    text(T.test, M + 8, 9, bold); y -= 30;
  }

  // Estado
  const status = order.status;
  const good = status === 'confirmed' || status === 'paid_pending_review';
  page.drawRectangle({ x: M, y: y - 30, width: 4, height: 44, color: good ? GREEN : RED });
  text(T.status[status] || status, M + 14, 13, bold);
  y -= 18;
  para(T.statusNote[status] || '', 9.5, font, MUTED, M + 14, CW - 14);
  y -= 12;

  // Cliente
  text(`${T.customer}: `, M, 10, bold); page.drawText(safe(order.customerName), { x: M + width(`${T.customer}: `, bold, 10), y, size: 10, font });
  y -= 14;
  text(`${T.whatsapp}: `, M, 10, bold); page.drawText(safe(order.customerPhone), { x: M + width(`${T.whatsapp}: `, bold, 10), y, size: 10, font });
  y -= 22;

  // Servicios
  text(T.services, M, 12, bold); y -= 8; rule();
  for (const i of items) {
    ensure(70);
    const name = (i.tourName[L] || i.tourName.es) + (i.variantId !== 'standard' ? ` · ${i.variantName[L] || i.variantName.es}` : '');
    text(name, M, 10.5, bold);
    right(T.item[i.bookingStatus] || i.bookingStatus, 9, bold, i.bookingStatus === 'confirmed' ? GREEN : i.bookingStatus === 'cancelled' ? RED : MUTED);
    y -= 14;
    const meta = [formatDate(i.date, L), i.time, `${i.people} ${i.mode === 'group' ? T.passengers : T.people}`].filter(Boolean).join(' · ');
    para(meta, 9.5, font, MUTED);
    if (i.pickup) para(`${T.pickup}: ${i.pickup}`, 9.5, font, MUTED);
    if (i.flight) para(`${T.flight}: ${i.flight}`, 9.5, font, MUTED);
    para(`${T.total} ${fmt(i.total)}   ·   ${T.deposit} ${fmt(i.deposit)}   ·   ${T.balance} ${fmt(i.balance)}`, 9.5);
    y -= 4; rule();
  }

  // Totales
  ensure(110);
  const sums = [
    [T.sumTotal, fmt(order.total), font],
    [T.sumDeposit, fmt(order.deposit), font],
    [T.sumFee, fmt(order.serviceFee), font],
    [T.sumPaid, fmt(order.charge), bold],
    [T.sumBalance, fmt(order.balance), bold]
  ];
  for (const [label, value, f] of sums) {
    text(label, M, 10, f); right(value, 10, f); y -= 16;
  }
  y -= 6;

  // Pago
  if (paidAttempt) {
    ensure(50);
    text(T.payment, M, 12, bold); y -= 8; rule();
    para(`${T.paidAt}: ${new Date(order.paidAt).toLocaleString(L === 'en' ? 'en-US' : 'es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' })}`, 9.5);
    para(`${T.boldRef}: ${paidAttempt.reference}${paidAttempt.paymentId ? ' · ' + paidAttempt.paymentId : ''}`, 9.5);
    y -= 8;
  }

  // Viajeros (sin fecha de nacimiento ni fotos)
  if (travelers) {
    ensure(50);
    text(T.travelers, M, 12, bold); y -= 8; rule();
    for (const t of travelers.list.filter(t => t.position < travelers.required)) {
      para(`${t.position + 1}. ${t.name} · ${countryName(t.nationality, L)}`, 9.5);
    }
    const missing = travelers.required - travelers.complete;
    if (missing > 0) para(T.travelersMissing(missing), 9.5, bold, RED);
    y -= 8;
  }

  // Pie
  ensure(60);
  rule();
  para(T.footer, 9, font, MUTED);
  para(`WhatsApp ${WA} · medallotour.com · ${T.terms}: ${order.policyVersion}`, 9, font, MUTED);

  return doc.save();
}
