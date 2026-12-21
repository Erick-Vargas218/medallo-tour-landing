import test from 'node:test';
import assert from 'node:assert/strict';
import { quoteItem, quoteCart, validateItem, validateDate, tourById, TOURS, LIMITS, priceLabel, dateBounds } from '../js/catalog.js';

const NOW = new Date('2026-11-28T15:00:00Z'); // sábado en Bogotá
// Próxima fecha (desde mañana) con el día de la semana indicado (0 = domingo).
export function nextDay(weekday, now = NOW, offset = 0) {
  const d = new Date(dateBounds(now).min + 'T12:00:00Z');
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + offset * 7);
  return d.toISOString().slice(0, 10);
}
const code = fn => { try { fn(); return 'OK'; } catch (e) { return e.code; } };
const MON = nextDay(1);

const item = (tourId, people, extra = {}) => ({
  tourId, people, variantId: tourById(tourId).variants[0]?.id, date: MON, pickup: 'Hotel El Poblado', time: '10:00', flight: 'AV9000',
  ageConfirmed: true, ...extra
});

test('Shopping Paisa: 1, 2, 3 y 4 personas (por grupo)', () => {
  const expected = { 1: [280000, 100000, 180000], 2: [280000, 100000, 180000], 3: [340000, 160000, 180000], 4: [340000, 160000, 180000] };
  for (const [people, [total, deposit, balance]] of Object.entries(expected)) {
    const q = quoteItem(item('shop', Number(people)));
    assert.deepEqual([q.total, q.deposit, q.balance], [total, deposit, balance], `shop x${people}`);
  }
  assert.equal(code(() => quoteItem(item('shop', 5))), 'GROUP_TOO_LARGE');
  assert.equal(code(() => quoteItem(item('shop', 0))), 'INVALID_PEOPLE');
});

test('Noche Paisa: mismo precio para 1 a 4 personas', () => {
  for (const people of [1, 2, 3, 4]) {
    const q = quoteItem(item('noche', people));
    assert.deepEqual([q.total, q.deposit, q.balance], [340000, 40000, 300000]);
  }
  assert.equal(code(() => quoteItem(item('noche', 5))), 'GROUP_TOO_LARGE');
});

test('Aeropuerto: todos los límites de pasajeros', () => {
  const cases = [[1, 165000, 45000], [4, 165000, 45000], [5, 300000, 80000], [7, 300000, 80000], [8, 375000, 105000],
    [10, 375000, 105000], [11, 440000, 120000], [15, 440000, 120000], [16, 500000, 150000], [19, 500000, 150000]];
  for (const [people, total, deposit] of cases) {
    const q = quoteItem(item('shu', people));
    assert.deepEqual([q.total, q.deposit, q.balance], [total, deposit, total - deposit], `shu x${people}`);
  }
  assert.equal(code(() => quoteItem(item('shu', 20))), 'GROUP_TOO_LARGE');
  assert.equal(code(() => quoteItem(item('shu', 0))), 'INVALID_PEOPLE');
});

test('Tarifas por persona de Sercoltour y Maxitours', () => {
  const cases = { c13: [75000, 12000], city: [75000, 12000], combo: [115000, 20000], gua: [129000, 30000], jar: [145000, 20000],
    sfe: [129000, 22000], rio: [259000, 25000], coffee: [219000, 21000] };
  for (const [id, [total, deposit]] of Object.entries(cases)) {
    const q = quoteItem(item(id, 3));
    assert.deepEqual([q.total, q.deposit], [total * 3, deposit * 3], id);
  }
  assert.equal(tourById('sfe').provider, 'maxitours');
  assert.equal(tourById('coffee').provider, 'maxitours');
});

test('Chiva Rumbera (Pablo): 75.000 por persona, anticipo 25.000, recogida opcional', () => {
  const q = quoteItem(item('chiva', 2));
  assert.deepEqual([q.total, q.deposit, q.balance], [150000, 50000, 100000]);
  assert.equal(tourById('chiva').provider, 'pablo');
  assert.equal(code(() => quoteItem(item('chiva', 21))), 'INVALID_PEOPLE');
  assert.equal(code(() => validateItem(item('chiva', 2, { pickup: '' }), NOW)), 'OK', 'sin recogida es válido');
});

test('Nápoles: variantes Básico y Safari; variante inválida', () => {
  assert.equal(quoteItem(item('nap', 2, { variantId: 'basic' })).total, 518000);
  assert.equal(quoteItem(item('nap', 2, { variantId: 'safari' })).total, 598000);
  assert.equal(quoteItem(item('nap', 2, { variantId: 'safari' })).deposit, 50000);
  assert.equal(code(() => quoteItem(item('nap', 2, { variantId: 'vip' }))), 'INVALID_VARIANT');
  assert.equal(code(() => quoteItem(item('c13', 2, { variantId: 'adult' }))), 'INVALID_VARIANT');
});

test('Límites de personas por servicio', () => {
  assert.equal(code(() => quoteItem(item('c13', 21))), 'INVALID_PEOPLE');
  assert.equal(code(() => quoteItem(item('c13', 2.5))), 'INVALID_PEOPLE');
  assert.equal(code(() => quoteItem(item('c13', '2'))), 'INVALID_PEOPLE');
  assert.equal(code(() => quoteItem(item('c13', -1))), 'INVALID_PEOPLE');
  assert.equal(quoteItem(item('c13', 20)).total, 1500000);
});

test('Opciones pendientes no se pueden cobrar', () => {
  for (const id of ['sil', 'par', 'pab']) {
    assert.equal(tourById(id).bookable, false, id);
    assert.equal(code(() => quoteItem({ tourId: id, people: 2, variantId: 'standard' })), 'OPTION_UNAVAILABLE', id);
  }
  assert.equal(code(() => quoteItem({ tourId: 'oriente', people: 2 })), 'OPTION_UNAVAILABLE');
  assert.equal(code(() => quoteItem({ tourId: '__proto__', people: 2 })), 'OPTION_UNAVAILABLE');
});

test('Tours con tarifa por edad exigen confirmar la edad mínima', () => {
  for (const id of ['sfe', 'rio', 'coffee']) {
    assert.equal(code(() => validateItem(item(id, 2, { ageConfirmed: false, date: nextDay(0) }), NOW)), 'AGE_CONFIRMATION_REQUIRED', id);
  }
  assert.equal(tourById('rio').minAge, 10);
  assert.equal(tourById('sfe').variants.length, 1, 'sin tarifa de niño habilitada');
});

test('Fechas: pasadas, hoy, inválidas, muy lejanas y días sin operación', () => {
  const shop = tourById('shop');
  assert.equal(code(() => validateDate(shop, '2026-11-27', NOW)), 'INVALID_DATE');
  assert.equal(code(() => validateDate(shop, '2026-11-28', NOW)), 'INVALID_DATE', 'hoy no se reserva en línea');
  assert.equal(code(() => validateDate(shop, '2026-02-30', NOW)), 'INVALID_DATE');
  assert.equal(code(() => validateDate(shop, '29/11/2026', NOW)), 'INVALID_DATE');
  assert.equal(code(() => validateDate(shop, '2028-01-01', NOW)), 'INVALID_DATE');
  assert.equal(code(() => validateDate(shop, nextDay(0), NOW)), 'UNAVAILABLE_DAY', 'Shopping no opera domingo');
  assert.equal(code(() => validateDate(tourById('sfe'), nextDay(1), NOW)), 'UNAVAILABLE_DAY', 'Santa Fe no sale lunes');
  assert.equal(code(() => validateDate(tourById('sfe'), nextDay(3), NOW)), 'UNAVAILABLE_DAY', 'Santa Fe no sale miércoles');
  assert.equal(code(() => validateDate(tourById('rio'), nextDay(2), NOW)), 'UNAVAILABLE_DAY', 'Río Claro no sale martes');
  assert.equal(validateDate(tourById('noche'), nextDay(0), NOW), nextDay(0));
  // A las 23:30 de Bogotá (04:30 UTC del día siguiente) "hoy" sigue siendo el día local.
  const late = new Date('2026-11-29T04:30:00Z');
  assert.equal(code(() => validateDate(tourById('noche'), '2026-11-28', late)), 'INVALID_DATE');
  assert.equal(validateDate(tourById('noche'), '2026-11-29', late), '2026-11-29');
});

test('Datos operativos requeridos', () => {
  assert.equal(code(() => validateItem(item('shu', 2, { flight: '' }), NOW)), 'FLIGHT_REQUIRED');
  assert.equal(code(() => validateItem(item('shu', 2, { time: '' }), NOW)), 'TIME_REQUIRED');
  assert.equal(code(() => validateItem(item('shu', 2, { time: '25:00' }), NOW)), 'INVALID_TIME');
  assert.equal(code(() => validateItem(item('noche', 2, { pickup: '  ' }), NOW)), 'PICKUP_REQUIRED');
  assert.equal(code(() => validateItem(item('c13', 2, { notes: 'x'.repeat(301) }), NOW)), 'TEXT_TOO_LONG');
  // Campos que no aplican al servicio se descartan.
  assert.equal(validateItem(item('city', 2), NOW).pickup, '');
});

test('Ejemplo obligatorio: Shopping para 2 + Noche para 4', () => {
  const cart = quoteCart([item('shop', 2), item('noche', 4)], NOW);
  assert.equal(cart.total, 620000);
  assert.equal(cart.deposit, 140000);
  assert.equal(cart.balance, 480000);
  // Tasa de servicio: 7% del anticipo, calculada por servicio.
  assert.equal(cart.serviceFee, 9800);
  assert.equal(cart.charge, 149800);
  assert.deepEqual(cart.items.map(i => [i.serviceFee, i.charge]), [[7000, 107000], [2800, 42800]]);
});

test('Tasa de servicio: se redondea al peso por servicio', () => {
  // Santa Fe: 22.000 por persona × 3 = 66.000 → 4.620.
  const q = quoteItem({ tourId: 'sfe', variantId: tourById('sfe').variants[0].id, people: 3 });
  assert.equal(q.serviceFee, 4620);
  assert.equal(q.charge, 70620);
  assert.equal(q.rate.serviceFeePercent, 7);
});

test('Carrito mixto y límites del carrito', () => {
  const cart = quoteCart([item('shop', 3), item('shu', 6), item('c13', 2), item('nap', 1, { variantId: 'safari' })], NOW);
  assert.equal(cart.total, 340000 + 300000 + 150000 + 299000);
  assert.equal(cart.deposit, 160000 + 80000 + 24000 + 25000);
  assert.equal(cart.balance, cart.total - cart.deposit);
  assert.equal(code(() => quoteCart([], NOW)), 'CART_EMPTY');
  assert.equal(code(() => quoteCart(Array(LIMITS.maxItems + 1).fill(item('c13', 1)), NOW)), 'CART_TOO_LARGE');
  // Importes del navegador ignorados.
  const tampered = quoteCart([{ ...item('shop', 2), total: 1000, deposit: 1000 }], NOW);
  assert.equal(tampered.deposit, 100000);
});

test('Cada línea conserva copia de la tarifa aplicada', () => {
  const q = quoteItem(item('shu', 9));
  assert.deepEqual(q.rate.tier, { min: 8, max: 10 });
  assert.equal(q.rate.unitDeposit, 105000);
  assert.equal(q.rate.provider, 'julian');
  assert.ok(q.rate.catalogVersion);
});

test('Textos de precio', () => {
  assert.equal(priceLabel(tourById('shop'), 'es'), 'Desde $280.000 COP por grupo · 4 horas');
  assert.equal(priceLabel(tourById('noche'), 'es'), '$340.000 COP por grupo de hasta 4 personas');
  assert.equal(priceLabel(tourById('shu'), 'en'), 'From $165,000 COP · per group');
  assert.ok(TOURS.every(t => typeof t.name.es === 'string' && typeof t.name.en === 'string'));
});
