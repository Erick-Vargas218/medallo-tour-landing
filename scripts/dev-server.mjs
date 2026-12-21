// Servidor local: sitio estático + funciones /api + simulador de Bold (BOLD_MOCK=true).
// Uso: npm run dev   (lee .env.local si existe)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuration } from '../api/_lib/config.js';
import { database } from '../api/_lib/db.js';
import { boldClient, mockBoldClient, signBody } from '../api/_lib/bold.js';
import { createApp } from '../api/_lib/app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4173);
const ORIGIN = `http://127.0.0.1:${PORT}`;
if (!process.env.APP_ORIGIN) process.env.APP_ORIGIN = `${ORIGIN},http://localhost:${PORT}`;

const config = configuration();
const bold = config.boldMock ? mockBoldClient({ origin: ORIGIN }) : boldClient(config);
const app = createApp({ db: () => database(), config, bold });
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const siteHeaders = Object.fromEntries(vercel.headers[0].headers.map(h => [h.key, h.value.replace(' upgrade-insecure-requests', '')]));

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const BLOCKED = /^\/(api|scripts|tests|node_modules|\.data|\.git|\.env)/;

async function toRequest(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  return new Request(ORIGIN + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
}
async function send(res, response) {
  const headers = {};
  response.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

function mockPage(link) {
  const l = bold.links.get(link);
  if (!l) return '<p>Link desconocido</p>';
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bold simulado</title>
  <style>body{font:16px system-ui;max-width:520px;margin:2rem auto;padding:0 1rem;background:#f4f4f4}main{background:#fff;padding:1.5rem;border-radius:12px}
  .t{background:#fcd116;padding:.4rem .8rem;border-radius:8px;font-weight:700}button{display:block;width:100%;margin:.5rem 0;padding:.8rem;font-size:1rem;border-radius:8px;border:1px solid #999;cursor:pointer}</style>
  <main><p class="t">SIMULADOR LOCAL DE BOLD — no es un cobro real</p><h1>$${l.total.toLocaleString('es-CO')} COP</h1>
  <p>Referencia: ${l.reference}<br>Link: ${l.id}<br>Estado: ${l.status}</p>
  <form method="post" action="/__mock-bold/act">
  <input type="hidden" name="link" value="${l.id}">
  <button name="outcome" value="approve">Pago aprobado (envía webhook)</button>
  <button name="outcome" value="approve_silent">Pago aprobado sin webhook (prueba la consulta)</button>
  <button name="outcome" value="reject">Pago rechazado</button>
  <button name="outcome" value="pending">Pago en proceso (PSE)</button>
  <button name="outcome" value="back">Volver sin pagar</button></form></main>`;
}

async function mockAction(req, res) {
  const form = new URLSearchParams(await new Response(req).text());
  const link = bold.links.get(form.get('link'));
  if (!link) { res.writeHead(404); res.end('Link desconocido'); return; }
  const outcome = form.get('outcome');
  const deliver = async type => {
    const raw = bold.webhookFor(link.id, type, { merchantId: config.merchantId || 'MOCKMERCHANT' });
    const response = await app(new Request(ORIGIN + '/api/bold-webhook', { method: 'POST', body: raw,
      headers: { 'content-type': 'application/json', 'x-bold-signature': signBody(raw, config.webhookSecret) } }));
    console.log(`[bold simulado] webhook ${type} → ${response.status}`, await response.text());
  };
  if (outcome === 'approve') await deliver('SALE_APPROVED');
  if (outcome === 'approve_silent') { link.status = 'PAID'; link.transactionId = 'MOCKPAY' + Date.now(); }
  if (outcome === 'reject') { link.status = 'REJECTED'; await deliver('SALE_REJECTED'); link.status = 'REJECTED'; }
  if (outcome === 'pending') link.status = 'PROCESSING';
  res.writeHead(303, { Location: link.callbackUrl || '/' });
  res.end();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, ORIGIN);
    if (url.pathname.startsWith('/api/')) return send(res, await app(await toRequest(req)));
    if (config.boldMock && url.pathname.startsWith('/__mock-bold/checkout/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(mockPage(url.pathname.split('/').pop()));
    }
    if (config.boldMock && url.pathname === '/__mock-bold/act' && req.method === 'POST') return mockAction(req, res);
    let file = decodeURIComponent(url.pathname);
    if (BLOCKED.test(file)) { res.writeHead(404); return res.end('Not found'); }
    if (file.endsWith('/')) file += 'index.html';
    const full = path.join(ROOT, path.normalize(file));
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...siteHeaders });
    fs.createReadStream(full).pipe(res);
  } catch (error) {
    console.error(error);
    res.writeHead(500); res.end('Error');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Medallo Tour local: ${ORIGIN}`);
  console.log(`Bold: ${config.boldMock ? 'SIMULADOR LOCAL' : config.boldEnv}. Pagos ${config.paymentsEnabled ? 'habilitados' : 'deshabilitados (falta: ' + config.missing.join(', ') + ')'}`);
  console.log(`Operación: ${config.adminEnabled ? ORIGIN + '/operacion.html' : 'deshabilitada (ADMIN_USERS / ADMIN_SESSION_SECRET)'}`);
});
