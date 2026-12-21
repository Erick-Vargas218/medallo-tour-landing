// Instancia única de la aplicación para las funciones de Vercel.
import { configuration } from './config.js';
import { database } from './db.js';
import { boldClient } from './bold.js';
import { createApp } from './app.js';

let app;
export function handle(request) {
  if (!app) {
    const config = configuration();
    if (config.missing.length) console.warn('Pagos deshabilitados. Falta configurar:', config.missing.join(', '));
    // El simulador de Bold solo existe en el servidor local (scripts/dev-server.mjs).
    app = createApp({ db: () => database(), config, bold: boldClient(config) });
  }
  return app(request);
}
