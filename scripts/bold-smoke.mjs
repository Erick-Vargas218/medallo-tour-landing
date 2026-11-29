// Prueba de humo contra la API real de Bold con LLAVES DE PRUEBA.
// Crea un link de 1.000 COP y lo consulta para verificar el formato del payload,
// la unidad de expiration_date y la respuesta de consulta. No imprime llaves.
// Uso: BOLD_ENV=test BOLD_IDENTITY_KEY=... npm run bold:smoke
import { configuration } from '../api/_lib/config.js';
import { boldClient } from '../api/_lib/bold.js';

const config = configuration();
if (config.boldEnv !== 'test') { console.error('Solo se ejecuta con BOLD_ENV=test.'); process.exit(1); }
if (!config.boldKey) { console.error('Falta BOLD_IDENTITY_KEY (llave de identidad de PRUEBAS del Botón de pagos).'); process.exit(1); }

const bold = boldClient(config);
const expiresAt = Date.now() + 20 * 60000;
const reference = 'MT-SMOKE-' + Date.now();
try {
  const link = await bold.createLink({ amount: 1000, reference, description: 'Prueba técnica Medallo Tour', expiresAt, callbackUrl: 'https://www.medallotour.com/pedido.html' });
  console.log('Link creado:', link.linkId, link.url);
  const status = await bold.getLink(link.linkId);
  console.log('Consulta:', JSON.stringify({ status: status.status, total: status.total, reference: status.reference, isSandbox: status.isSandbox }));
  const exp = Number(status.expirationDate);
  if (exp) {
    const asMs = exp > 1e17 ? exp / 1e6 : exp;
    const drift = Math.abs(asMs - expiresAt);
    console.log(`expiration_date devuelto: ${status.expirationDate} → ${new Date(asMs).toISOString()} (diferencia ${Math.round(drift / 1000)} s)`);
    if (drift > 120000) console.warn('ATENCIÓN: la expiración no coincide. Revisa la unidad de expiration_date.');
  } else console.warn('Bold no devolvió expiration_date; verifica la expiración en el panel.');
  if (status.reference && status.reference !== reference) console.warn('ATENCIÓN: la referencia devuelta difiere de la enviada.');
} catch (error) {
  console.error('Fallo:', error.code || error.message, error.status ? `(HTTP ${error.status})` : '');
  process.exit(1);
}
