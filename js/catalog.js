// Catálogo y reglas de cobro de Medallo Tour.
// Este módulo lo importan el navegador (js/cart.js) y el servidor (api/_lib).
// Todos los importes son pesos colombianos (COP) enteros. Los anticipos son
// importes fijos (no porcentajes). Una opción sin reglas completas no se puede
// cobrar en línea: se mantiene la consulta por WhatsApp.

export const CATALOG_VERSION = '2026-12-20.1';
export const CURRENCY = 'COP';
export const LIMITS = Object.freeze({
  maxItems: 10,          // servicios por orden
  minDeposit: 1000,      // mínimo de Bold por transacción
  maxDeposit: 5000000,   // máximo de Bold para tarjeta y PSE
  maxDaysAhead: 365,
  maxText: 300
});

// Tasa de servicio sobre el anticipo que se paga en línea. Se calcula por
// servicio (redondeada al peso) para poder devolverla servicio por servicio.
export const SERVICE_FEE_PERCENT = 7;
export const serviceFee = deposit => Math.round(deposit * SERVICE_FEE_PERCENT / 100);

const t = (es, en) => ({ es, en });

const PROVIDERS = {
  maxitours: 'Maxitours',
  sercoltour: 'Sercoltour',
  julian: 'Julián',
  pablo: 'Pablo'
};

// Campos operativos que pide cada servicio.
const PICKUP = { pickup: 'required' };
const PICKUP_OPT = { pickup: 'optional' };

function perPerson(id, name, provider, total, deposit, extra = {}) {
  return {
    id, name, provider, mode: 'person', bookable: true,
    minPeople: 1, maxPeople: 20,
    variants: [{ id: 'standard', name: t('Tarifa por persona', 'Per person'), total, deposit }],
    fields: {}, ...extra
  };
}

function perGroup(id, name, provider, tiers, extra = {}) {
  return {
    id, name, provider, mode: 'group', bookable: true,
    minPeople: Math.min(...tiers.map(r => r.min)),
    maxPeople: Math.max(...tiers.map(r => r.max)),
    variants: [{ id: 'standard', name: t('Servicio por grupo', 'Group service'), tiers }],
    fields: {}, ...extra
  };
}

function pending(id, name, reason, provider = null) {
  return { id, name, provider, bookable: false, reason, variants: [], fields: {} };
}

// Tarifas de adulto para tours con precios por edad. Los anticipos de menores
// no están definidos: niños y bebés se atienden por WhatsApp.
function adultOnly(minAge) {
  return {
    minAge,
    ageNote: t(
      `Reserva en línea solo para personas de ${minAge} años o más. Para niños o bebés, escríbenos por WhatsApp.`,
      `Online booking is for people aged ${minAge} or older. For children or infants, message us on WhatsApp.`
    )
  };
}

export const TOURS = [
  perPerson('c13', t('Tour Comuna 13', 'Comuna 13 Tour'), 'sercoltour', 75000, 12000, {
    fields: { time: 'optional' }
  }),
  perPerson('city', t('City Tour', 'City Tour'), 'sercoltour', 75000, 12000),
  perPerson('combo', t('City Tour + Comuna 13', 'City Tour + Comuna 13'), 'sercoltour', 115000, 20000),
  perPerson('gua', t('Tour Guatapé', 'Guatapé Tour'), 'sercoltour', 129000, 30000),
  // Proveedor: Pablo. Total 75.000 por persona; el anticipo de 25.000 es la
  // ganancia de Medallo Tour. Salidas 7:00 pm u 8:30 pm; la recogida es opcional
  // porque el punto de salida habitual es la Calle 70.
  perPerson('chiva', t('Chiva Rumbera', 'Chiva Rumbera'), 'pablo', 75000, 25000, {
    fields: { time: 'optional', ...PICKUP_OPT }
  }),
  perGroup('noche', t('Noche Paisa Tour', 'Noche Paisa Tour'), 'julian', [
    { min: 1, max: 4, total: 340000, deposit: 40000 }
  ], { fields: { time: 'optional', ...PICKUP }, groupNote: t(
    'Precio único para 1 a 4 personas. Grupos más grandes: cotiza por WhatsApp.',
    'One price for 1 to 4 people. Larger groups: ask for a quote on WhatsApp.'
  ) }),
  perGroup('shop', t('Shopping Paisa Tour', 'Shopping Paisa Tour'), 'julian', [
    { min: 1, max: 2, total: 280000, deposit: 100000 },
    { min: 3, max: 4, total: 340000, deposit: 160000 }
  ], { durationHours: 4, weekdays: [1, 2, 3, 4, 5, 6], fields: { time: 'optional', ...PICKUP },
    groupNote: t('Servicio de 4 horas. Grupos de más de 4 personas: cotiza por WhatsApp.',
      '4-hour service. Groups of more than 4: ask for a quote on WhatsApp.') }),
  pending('sil', t('Tour Silleteros', 'Silleteros Tour'), 'provider_pending'),
  perPerson('sfe', t('Tour Santa Fe de Antioquia', 'Santa Fe de Antioquia Tour'), 'maxitours', 129000, 22000, {
    weekdays: [0, 2, 4, 5, 6], ...adultOnly(8), fields: PICKUP_OPT,
    variants: [{ id: 'adult', name: t('Adulto (8 años en adelante)', 'Adult (age 8+)'), total: 129000, deposit: 22000 }]
  }),
  perPerson('rio', t('Tour Río Claro', 'Río Claro Tour'), 'maxitours', 259000, 25000, {
    weekdays: [0, 3, 4, 5, 6], ...adultOnly(10), fields: PICKUP_OPT,
    variants: [{ id: 'adult', name: t('Persona de 10 años en adelante', 'Person age 10+'), total: 259000, deposit: 25000 }]
  }),
  perPerson('coffee', t('Coffee Tour', 'Coffee Tour'), 'maxitours', 219000, 21000, {
    ...adultOnly(8), fields: PICKUP_OPT,
    variants: [{ id: 'adult', name: t('Adulto (8 años en adelante)', 'Adult (age 8+)'), total: 219000, deposit: 21000 }]
  }),
  perPerson('jar', t('Jardín de Antioquia', 'Jardín de Antioquia'), 'sercoltour', 145000, 20000),
  pending('par', t('Tour Parapente', 'Paragliding Tour'), 'variant_pending', 'sercoltour'),
  {
    id: 'nap', name: t('Hacienda Nápoles · Santorini', 'Hacienda Nápoles · Santorini'), provider: 'sercoltour',
    mode: 'person', bookable: true, minPeople: 1, maxPeople: 20, fields: {},
    variants: [
      { id: 'basic', name: t('Básico', 'Basic'), total: 259000, deposit: 25000 },
      { id: 'safari', name: t('Safari', 'Safari'), total: 299000, deposit: 25000 }
    ]
  },
  pending('pab', t('Tour de Pablo', 'Pablo Tour'), 'provider_pending'),
  perGroup('shu', t('Traslado aeropuerto', 'Airport shuttle'), 'julian', [
    { min: 1, max: 4, total: 165000, deposit: 45000 },
    { min: 5, max: 7, total: 300000, deposit: 80000 },
    { min: 8, max: 10, total: 375000, deposit: 105000 },
    { min: 11, max: 15, total: 440000, deposit: 120000 },
    { min: 16, max: 19, total: 500000, deposit: 150000 }
  ], { fields: { time: 'required', flight: 'required', ...PICKUP },
    groupNote: t('Precio por trayecto según el número de pasajeros.', 'Price per trip by number of passengers.') })
];

// Pendientes del negocio que no se muestran al cliente:
// - Vuelta a Oriente (Sercoltour 145.000 / 20.000) no está en el catálogo publicado.
// - Parapente: la tabla del proveedor (350.000 / 20.000) no corresponde a la
//   modalidad publicada desde 220.000.

export const PENDING_REASONS = {
  total_pending: t('Consulta disponibilidad y reserva por WhatsApp.',
    'Ask for availability and book on WhatsApp.'),
  provider_pending: t('Este tour se reserva por WhatsApp.',
    'This tour is booked on WhatsApp.'),
  variant_pending: t('Elige tu modalidad de vuelo con nosotros por WhatsApp.',
    'Choose your flight option with us on WhatsApp.')
};

export const ERRORS = {
  OPTION_UNAVAILABLE: t('Este servicio todavía no se puede pagar en línea.', 'This service cannot be paid online yet.'),
  INVALID_VARIANT: t('Elige una modalidad válida.', 'Choose a valid option.'),
  INVALID_PEOPLE: t('Revisa el número de personas.', 'Check the number of people.'),
  GROUP_TOO_LARGE: t('Para grupos más grandes, cotiza por WhatsApp.', 'For larger groups, ask for a quote on WhatsApp.'),
  INVALID_DATE: t('Elige una fecha válida a partir de mañana.', 'Choose a valid date from tomorrow on.'),
  UNAVAILABLE_DAY: t('Este tour no opera ese día de la semana.', 'This tour does not run on that day of the week.'),
  AGE_CONFIRMATION_REQUIRED: t('Confirma la edad mínima de los pasajeros.', 'Confirm the minimum age of the passengers.'),
  TIME_REQUIRED: t('Indica la hora.', 'Enter the time.'),
  INVALID_TIME: t('Revisa la hora.', 'Check the time.'),
  PICKUP_REQUIRED: t('Indica la dirección de recogida.', 'Enter the pickup address.'),
  FLIGHT_REQUIRED: t('Indica el número de vuelo.', 'Enter the flight number.'),
  TEXT_TOO_LONG: t('El texto es demasiado largo.', 'The text is too long.'),
  CART_EMPTY: t('Tu carrito está vacío.', 'Your cart is empty.'),
  CART_TOO_LARGE: t(`Puedes reservar hasta ${LIMITS.maxItems} servicios por orden.`, `You can book up to ${LIMITS.maxItems} services per order.`),
  DEPOSIT_OUT_OF_RANGE: t('El anticipo supera el límite de pago en línea. Escríbenos por WhatsApp.', 'The deposit exceeds the online payment limit. Message us on WhatsApp.'),
  INVALID_RATE: t('Tarifa no disponible.', 'Rate unavailable.')
};

export class CatalogError extends Error {
  constructor(code, field) { super(code); this.code = code; this.field = field; }
}
const fail = (code, field) => { throw new CatalogError(code, field); };

export function tourById(id) { return TOURS.find(tour => tour.id === id) || null; }
export const bookableTours = () => TOURS.filter(tour => tour.bookable);

export function money(amount, lang = 'es') {
  const n = new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'es-CO', { maximumFractionDigits: 0 }).format(amount);
  return '$' + n + ' COP';
}

// Fecha de hoy en Medellín (UTC-5, sin horario de verano).
export function bogotaToday(now = new Date()) {
  return new Date(now.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}
function addDays(iso, days) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function dateBounds(now = new Date()) {
  const today = bogotaToday(now);
  return { min: addDays(today, 1), max: addDays(today, LIMITS.maxDaysAhead) };
}

export function validateDate(tour, date, now = new Date()) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('INVALID_DATE', 'date');
  const d = new Date(date + 'T12:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date) fail('INVALID_DATE', 'date');
  const { min, max } = dateBounds(now);
  if (date < min || date > max) fail('INVALID_DATE', 'date');
  if (tour.weekdays && !tour.weekdays.includes(d.getUTCDay())) fail('UNAVAILABLE_DAY', 'date');
  return date;
}

function cleanText(value, field, required, max = LIMITS.maxText) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') fail('INVALID_RATE', field);
  // Quita caracteres de control y espacios repetidos.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > max) fail('TEXT_TOO_LONG', field);
  if (required && !text) fail(field.toUpperCase() + '_REQUIRED', field);
  return text;
}

// Calcula el importe de un servicio. Ignora cualquier importe enviado por el
// cliente: solo se usan id del tour, modalidad y número de personas.
export function quoteItem(input) {
  const tour = tourById(input && input.tourId);
  if (!tour || !tour.bookable) fail('OPTION_UNAVAILABLE', 'tourId');
  const variant = tour.variants.find(v => v.id === input.variantId);
  if (!variant) fail('INVALID_VARIANT', 'variantId');
  const people = input.people;
  if (!Number.isSafeInteger(people) || people < tour.minPeople) fail('INVALID_PEOPLE', 'people');
  if (people > tour.maxPeople) fail(tour.mode === 'group' ? 'GROUP_TOO_LARGE' : 'INVALID_PEOPLE', 'people');
  let rate = variant, tier = null;
  if (tour.mode === 'group') {
    tier = variant.tiers.find(r => people >= r.min && people <= r.max);
    if (!tier) fail('INVALID_PEOPLE', 'people');
    rate = tier;
  }
  const factor = tour.mode === 'person' ? people : 1;
  const total = rate.total * factor;
  const deposit = rate.deposit * factor;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(deposit) || deposit <= 0 || total < deposit) fail('INVALID_RATE');
  const fee = serviceFee(deposit);
  return {
    tourId: tour.id, variantId: variant.id, people, mode: tour.mode,
    total, deposit, balance: total - deposit, serviceFee: fee, charge: deposit + fee, currency: CURRENCY,
    // Copia de la tarifa aplicada que se guarda con la orden.
    rate: {
      catalogVersion: CATALOG_VERSION, provider: tour.provider, mode: tour.mode,
      tourName: tour.name, variantName: variant.name,
      unitTotal: rate.total, unitDeposit: rate.deposit, serviceFeePercent: SERVICE_FEE_PERCENT,
      tier: tier ? { min: tier.min, max: tier.max } : null
    }
  };
}

// Valida un servicio completo del carrito (tarifa, fecha y datos operativos).
export function validateItem(input, now = new Date()) {
  if (!input || typeof input !== 'object') fail('OPTION_UNAVAILABLE');
  const quote = quoteItem(input);
  const tour = tourById(quote.tourId);
  const date = validateDate(tour, input.date, now);
  if (tour.minAge && input.ageConfirmed !== true) fail('AGE_CONFIRMATION_REQUIRED', 'ageConfirmed');
  const f = tour.fields || {};
  let time = '';
  if (f.time) {
    time = cleanText(input.time, 'time', f.time === 'required', 5);
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('INVALID_TIME', 'time');
  }
  const pickup = f.pickup ? cleanText(input.pickup, 'pickup', f.pickup === 'required', 200) : '';
  const flight = f.flight ? cleanText(input.flight, 'flight', true, 20) : '';
  const notes = cleanText(input.notes, 'notes', false);
  return { ...quote, date, time, pickup, flight, notes, ageConfirmed: Boolean(tour.minAge) };
}

export function quoteCart(items, now = new Date()) {
  if (!Array.isArray(items) || items.length === 0) fail('CART_EMPTY');
  if (items.length > LIMITS.maxItems) fail('CART_TOO_LARGE');
  const lines = items.map(item => validateItem(item, now));
  const sum = key => lines.reduce((acc, line) => acc + line[key], 0);
  const totals = { total: sum('total'), deposit: sum('deposit'), balance: sum('balance'),
    serviceFee: sum('serviceFee'), charge: sum('charge'), currency: CURRENCY };
  // Lo que se cobra en Bold es el anticipo más la tasa de servicio.
  if (totals.charge < LIMITS.minDeposit || totals.charge > LIMITS.maxDeposit) fail('DEPOSIT_OUT_OF_RANGE');
  return { items: lines, ...totals, catalogVersion: CATALOG_VERSION };
}

// Texto corto de precio para tarjetas y fichas.
export function priceLabel(tour, lang = 'es') {
  const en = lang === 'en';
  if (!tour || !tour.bookable) return en ? 'Ask for a quote' : 'Consultar tarifa';
  const rates = tour.variants.flatMap(v => v.tiers || [v]);
  const min = Math.min(...rates.map(r => r.total));
  const from = rates.some(r => r.total !== min) ? (en ? 'From ' : 'Desde ') : '';
  if (tour.id === 'noche') return money(min, lang) + (en ? ' per group of up to 4 people' : ' por grupo de hasta 4 personas');
  if (tour.id === 'shop') return from + money(min, lang) + (en ? ' per group · 4 hours' : ' por grupo · 4 horas');
  const unit = tour.mode === 'group' ? (en ? 'per group' : 'por grupo') : (en ? 'per person' : 'por persona');
  return from + money(min, lang) + ' · ' + unit;
}

export function depositLabel(tour, lang = 'es') {
  if (!tour || !tour.bookable) return '';
  const en = lang === 'en';
  const rates = tour.variants.flatMap(v => v.tiers || [v]);
  const min = Math.min(...rates.map(r => r.deposit));
  const from = rates.some(r => r.deposit !== min) ? (en ? 'from ' : 'desde ') : '';
  const unit = tour.mode === 'group' ? (en ? 'per group' : 'por grupo') : (en ? 'per person' : 'por persona');
  return (en ? 'Online deposit ' : 'Anticipo en línea ') + from + money(min, lang) + ' ' + unit;
}

export function formatDate(iso, lang = 'es') {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return String(iso || '');
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'es-CO', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(iso + 'T12:00:00Z'));
}
