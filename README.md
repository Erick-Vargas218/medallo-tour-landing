# Medallo Tour — Landing Page

Landing page de **Medallo Tour**, publicada en Vercel desde GitHub. El sitio es HTML,
CSS y JavaScript puro; el carrito y el cobro de anticipos con Bold usan funciones de
Vercel en `api/` y PostgreSQL. Ver [`PAGOS_BOLD.md`](PAGOS_BOLD.md).

## Flujo de publicación

- Repositorio: `Erick-Vargas218/medallo-tour-landing`
- Rama de producción: `main`
- Plataforma de hosting: Vercel
- Perfil o equipo de Vercel: `topsale-3582`
- Cada `push` a `main` debe generar un deployment de producción automático.

La configuración de seguridad del hosting está versionada en `vercel.json`.
Los pasos de configuración inicial, dominio y analítica están en
[`DEPLOYMENT_VERCEL.md`](DEPLOYMENT_VERCEL.md).

## Ver el sitio localmente

Sitio estático: abre `index.html` (el carrito queda solo con WhatsApp).
Con carrito y pagos simulados: `npm install` y `npm run dev` (ver `PAGOS_BOLD.md`).
Pruebas: `npm test`. Parámetros disponibles:

- `?lang=en`: abre en inglés.
- `?theme=dark`: abre en modo oscuro.
- `?lang=en&theme=dark`: combina ambos.

## Estructura

```text
medallo-tour-landing/
├── index.html, pedido.html, operacion.html
├── css/styles.css, css/commerce.css
├── js/main.js            # sitio, traducciones y fichas
├── js/catalog.js         # tarifas y anticipos (navegador y servidor)
├── js/cart.js, order.js, ops.js, page.js
├── api/                  # funciones de Vercel (api/_lib = lógica)
├── scripts/, tests/
├── assets/img/
├── favicon.png
└── vercel.json
```

## Ediciones frecuentes

| Cambio | Archivo |
|---|---|
| Número y mensajes de WhatsApp | `js/main.js` (`WA_PHONE`, `WA_MESSAGES`, `WA_TOURS`) |
| Tarifas y anticipos cobrados | `js/catalog.js` (y el texto visible en `index.html` / `js/main.js`; `npm test` verifica que coincidan) |
| Textos principales | `index.html` |
| Traducciones al inglés | `js/main.js` (diccionario `T`) |
| Redes sociales | `index.html` |
| Fotos | `assets/img/` |

## SEO pendiente del dominio

Cuando se confirme el dominio definitivo, se debe agregar su URL absoluta como
`canonical`, `og:url` y en `og:image` dentro de `index.html`.
