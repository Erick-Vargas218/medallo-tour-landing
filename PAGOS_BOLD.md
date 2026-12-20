# Carrito y anticipos con Bold

El cliente arma un carrito con varios servicios, paga **solo la suma de los anticipos**
en el checkout alojado de Bold (API de links de pago) y recibe una orden en estado
**“Anticipo recibido · Pendiente de revisión”**. Operación confirma cada servicio y el
saldo se cobra en persona (efectivo o datáfono).

> Pago aprobado ≠ reserva confirmada. El anticipo se acredita con Bold; la reserva la
> confirma operación servicio por servicio.

## Estado actual

| Parte | Estado |
|---|---|
| Catálogo y reglas (`js/catalog.js`) | Implementado. Mismo cálculo en navegador y servidor. |
| Carrito (`js/cart.js`) | Implementado. ES/EN, claro/oscuro, móvil, teclado. |
| Órdenes, intentos de pago, webhook (`api/`) | Implementado y probado con el simulador y con pruebas automáticas. |
| Página privada de la orden (`pedido.html`) | Implementada. |
| Operación (`operacion.html`) | Implementada. |
| Conexión real con Bold | **Preview**: configurada con el sandbox de Bold. **Production**: llaves de producción cargadas en Vercel (20-dic-2026); webhook de producción registrado en Bold. Falta el pago real de bajo valor. |
| Base de datos | Preview y Production **comparten** el proyecto de Supabase `medallo-tour-preview` (plan Pro, respaldos diarios). Cada orden guarda su ambiente (`env`) y el servidor rechaza pagos de otro ambiente. |
| Términos y condiciones | Versión final `2026-12-20` (ver abajo). |
| Producción | **Variables completas (12/12) con `PAYMENTS_ENABLED=false`.** Los pagos se activan al final de la lista de la sección 6. |

## Cambios del 1 de diciembre de 2026

- **Tasa de servicio del 7% sobre el anticipo** (`SERVICE_FEE_PERCENT` en `js/catalog.js`).
  Se calcula por servicio y se redondea al peso. Bold cobra anticipo + tasa; el saldo no
  cambia. Ejemplo obligatorio: anticipo 140.000 + tasa 9.800 = **149.800** cobrado en
  línea, saldo 480.000. Operación puede devolver hasta anticipo + tasa por servicio.
- **Datos de los viajeros después del pago** (`pedido.html`): nombre, nacionalidad
  (ISO, `js/countries.js`), fecha de nacimiento y foto del pasaporte (JPG/PNG, máx.
  2,5 MB; el navegador la reduce antes de subirla). Se necesitan tantos viajeros como
  personas tenga el servicio más grande de la orden. Exige autorización expresa (dato
  sensible). Las fotos se guardan en la tabla `travelers` (RLS, sin acceso por la API
  de Supabase). Solo los operadores las ven (`/api/admin/passport`), y cada consulta queda
  en el historial. Operación puede borrar las fotos de una orden.
- **PDF de la reserva** (`/api/order-pdf`, `api/_lib/pdf.js`): disponible con el
  anticipo pagado, en ES/EN. No incluye fotos ni fechas de nacimiento. Nunca dice
  “confirmada” si operación no confirmó.
- **Términos y condiciones** (`terminos.html`): ES/EN con la política de tratamiento
  de datos. Ver “Cambios del 20 de diciembre de 2026” para la versión vigente.

## Cambios del 20 de diciembre de 2026

- **Términos y condiciones definitivos**, versión `2026-12-20`. En producción,
  `BOOKING_POLICY_VERSION` debe ser exactamente `2026-12-20`. Si se edita el texto de
  los términos, se sube la versión (cada reserva guarda la versión que aceptó).
- **Política de cancelación y devoluciones**:
  - Cancelación hasta 24 horas antes del servicio: se devuelve el anticipo del servicio.
    Con menos tiempo o sin presentarse (no show): no se devuelve.
  - Cambio de fecha sin costo hasta 48 horas antes, según disponibilidad.
  - Si Medallo Tour cancela o hay fuerza mayor: otra fecha o devolución del anticipo.
  - **La tasa de servicio no se devuelve**, salvo que la ley exija devolver todo lo
    pagado (retracto, art. 47 de la Ley 1480). Por eso en operación, al registrar una
    devolución, el valor sugerido es solo el anticipo; el máximo permitido incluye la
    tasa únicamente para el caso de retracto.
  - Plazo estimado de devolución: hasta 15 días hábiles.
- **Datos de la empresa y contacto**: VAGU DIGITAL S.A.S., correo
  `admin@medallotour.com`.
- **Seguro**: los términos dicen que todos los servicios incluyen un seguro para las
  personas que participan, según las condiciones de la póliza.
- **Texto del carrito** (`policyList` en `js/cart.js`) y línea de las fichas de Santa
  Fe, Río Claro y Coffee Tour (`js/main.js`) alineados con esta política. Los
  términos ya no tienen aviso de borrador ni `noindex`.

## 1. Cómo funciona

1. `POST /api/checkout`: el servidor recalcula cada servicio con el catálogo (ignora
   importes enviados por el navegador), compara con el total que vio el cliente
   (`PRICE_CHANGED` si difiere), guarda la orden con copia de la tarifa aplicada y crea
   un link de Bold por el anticipo total.
2. El navegador va a `checkout.bold.co`. Bold devuelve al cliente a
   `/pedido.html?pedido=<id>`. **Esa redirección no acredita nada.**
3. El pago se acredita solo por:
   - el webhook de Bold (`POST /api/bold-webhook`) con firma válida, comercio, importe
     y moneda correctos; o
   - una consulta del servidor a `GET /online/link/v1/{LNK}` que devuelve `PAID` con el
     importe correcto (página de la orden, panel de operación).
4. En el ambiente de pruebas Bold firma los webhooks con llave vacía (cualquiera podría
   falsificarlos), así que en pruebas cada webhook aprobado se confirma con la API.
   Además, Bold **no envía webhooks automáticos** para transacciones de prueba: el
   estado llega por consulta.

### Estados (separados)

| Concepto | Estados |
|---|---|
| Anticipo (orden) | pendiente · en proceso · pagado · anulado |
| Reserva (cada servicio) | pendiente de revisión · confirmada · requiere ajuste · cancelada |
| Saldo presencial (cada servicio) | pendiente · parcial · cobrado · no aplica |
| Devolución (cada servicio) | sin devolución · por decidir · parcial · devuelta · no se devuelve |

Cancelar un servicio **no** registra una devolución: la deja “por decidir”. Operación
registra después la devolución realizada (monto, medio y nota) o la decisión de no devolver.

### Reintentos, doble clic y resultados inciertos

- Cada carrito usa una llave de idempotencia y un token de acceso generados en el
  navegador. Repetir la solicitud devuelve la misma orden y el mismo link.
- Solo puede existir un intento de pago abierto por orden (índice único en la base).
- Si Bold no responde al crear el link, ese intento queda “incierto” y nunca se entrega
  al cliente; el reintento crea otro con referencia nueva.
- Antes de reemplazar un link por vencimiento, se consulta Bold: si está `PROCESSING`
  (PSE) no se crea otro.
- Si llegara un segundo pago aprobado para la misma orden, se marca la alerta
  “Pago duplicado: revisar devolución” en operación.
- Notificaciones repetidas (mismo `id`) se ignoran; un rechazo tardío no revierte un pago.

## 2. Archivos

```text
js/catalog.js          Tarifas, anticipos, validaciones (compartido)
js/cart.js             Carrito y pago (módulo cargado por index.html)
js/order.js, pedido.html   Página privada de la orden
js/ops.js, operacion.html  Panel de operación
js/page.js             Idioma/tema de páginas secundarias
css/commerce.css       Estilos nuevos (usa las variables de styles.css)
api/*.js               Funciones de Vercel (config, checkout, order, bold-webhook, admin/[op])
api/_lib/              Lógica del servidor (no se publica como archivo estático)
scripts/               Servidor local, base de datos, contraseñas, prueba de Bold
tests/                 Pruebas automáticas (SQLite y PostgreSQL vía PGlite)
```

Para cambiar una tarifa: editar `js/catalog.js` **y** el texto visible en `index.html` /
`js/main.js`. `npm test` falla si no coinciden. Sube `CATALOG_VERSION` al cambiar tarifas.

## 3. Desarrollo local

```bash
npm install
cp .env.example .env.local   # BOLD_MOCK=true usa el simulador local de Bold
npm run admin:password -- tu-usuario operator   # pega la salida en ADMIN_USERS
npm run dev                  # http://127.0.0.1:4173
npm test
```

El simulador (`/__mock-bold/…`) permite aprobar, rechazar, dejar en proceso o aprobar
sin webhook. Está bloqueado en Vercel.

## 4. Variables de entorno (Vercel › Settings › Environment Variables)

Configura **Preview** (pruebas) y **Production** por separado. Nunca copies llaves al
repositorio ni al chat.

| Variable | Preview (pruebas) | Production |
|---|---|---|
| `DATABASE_URL` | Base PostgreSQL (Supabase `medallo-tour-preview`) | La misma base (ver nota abajo) |
| `DATABASE_CA_CERT` | Certificado de Supabase (PEM) | Igual |
| `APP_ORIGIN` | opcional (se agrega el dominio del preview) | `https://www.medallotour.com` (y la variante sin www si se usa) |
| `PAYMENTS_ENABLED` | `true` | `false` hasta completar la sección 6 |
| `BOLD_ENV` | `test` | `production` (obligatorio; producción rechaza `test`) |
| `BOLD_IDENTITY_KEY` | Llave de identidad **de pruebas** del Botón de pagos | Llave de identidad de producción |
| `BOLD_SECRET_KEY` | (no se usa para firmar en pruebas) | Llave secreta de producción |
| `BOLD_MERCHANT_ID` | opcional | Obligatorio (`data.merchant_id` del webhook) |
| `BOOKING_POLICY_VERSION` | opcional | Obligatorio: versión aprobada de las condiciones |
| `BOLD_LINK_MINUTES` | `30` | `30` |
| `ADMIN_USERS` | `usuario:operator:hash;…` | igual (una entrada por persona) |
| `ADMIN_SESSION_SECRET` | 32+ caracteres aleatorios | otro valor distinto |

Base de datos: Preview y Production usan **el mismo proyecto de Supabase**
(`medallo-tour-preview`, región East US, cerca de las funciones de Vercel `iad1`). Se
decidió así para no pagar un segundo proyecto. Consecuencias a tener en cuenta:

- Las órdenes de prueba y las reales quedan en las mismas tablas, separadas por la
  columna `env` (`test` / `production`). El servidor rechaza pagar una orden de otro
  ambiente (`ENVIRONMENT_MISMATCH`), pero `/operacion.html` las muestra juntas.
- Antes de activar `PAYMENTS_ENABLED=true` se borran las órdenes con `env = 'test'`
  (SQL abajo, en el SQL Editor de Supabase) y se comprueba con
  `SELECT env, count(*) FROM orders GROUP BY env;`, que no debe devolver filas.
- Después de salir a producción, quita `DATABASE_URL` y `DATABASE_CA_CERT` de Preview o
  pon `PAYMENTS_ENABLED=false` en Preview, para que las pruebas de ramas no ensucien la
  base real. Las pruebas locales se hacen con `npm run dev` (simulador de Bold + SQLite).
- Las 9 órdenes de prueba existentes al 20-dic-2026 se borran en ese paso.

SQL de limpieza de pruebas (solo borra filas con `env = 'test'`; ejecútalo una sola vez,
antes de activar los pagos, y nunca después de haber recibido pagos reales sin revisar
el resultado de `SELECT env, count(*) FROM orders GROUP BY env;`):

```sql
BEGIN;
DELETE FROM travelers        WHERE order_id IN (SELECT id FROM orders WHERE env = 'test');
DELETE FROM audit_log        WHERE order_id IN (SELECT id FROM orders WHERE env = 'test');
DELETE FROM payment_attempts WHERE order_id IN (SELECT id FROM orders WHERE env = 'test');
DELETE FROM payment_events   WHERE order_id IN (SELECT id FROM orders WHERE env = 'test') OR order_id IS NULL;
DELETE FROM order_items      WHERE order_id IN (SELECT id FROM orders WHERE env = 'test');
DELETE FROM orders           WHERE env = 'test';
COMMIT;
```

- `DATABASE_URL`: Connect › **Transaction pooler** (puerto 6543), con la contraseña de la base.
- `DATABASE_CA_CERT`: Database Settings › SSL Configuration › Download certificate
  (contenido completo del archivo). La conexión se verifica con ese certificado.
- `db:init` crea las tablas, activa RLS y quita los permisos de `anon` y
  `authenticated`: la API pública de Supabase no puede leer ni escribir las órdenes.
  Solo el servidor (usuario dueño) accede. No crees políticas RLS para estas tablas.

```bash
DATABASE_URL="…" DATABASE_CA_CERT="$(cat supabase-ca.crt)" npm run db:init
```

## 5. Bold: configuración y pruebas

En el panel de Bold (cuenta de Medallo Tour) › Integraciones:

1. **Llaves**: el link de pagos usa las llaves del **Botón de pagos**. Copia la llave de
   identidad de pruebas a `BOLD_IDENTITY_KEY` (Preview). No regeneres llaves sin revisar
   qué otras integraciones las usan: regenerar invalida las existentes.
2. **Prueba de humo** (crea un link de 1.000 COP en el sandbox y lo consulta):
   `BOLD_ENV=test BOLD_IDENTITY_KEY=… npm run bold:smoke`
   Verifica: que el link se crea, que `expiration_date` vuelve con la hora esperada
   (la documentación dice nanosegundos, pero sus ejemplos parecen milisegundos) y que la
   referencia devuelta es la enviada.
3. **Webhook de producción**: `https://www.medallotour.com/api/bold-webhook`, eventos de
   venta y anulación. **Registrado el 20-dic-2026** con “Webhook de prueba” apagado y los
   eventos Venta aprobada, Venta rechazada y Anulación aprobada. Bold no entregó ninguna
   clave al crearlo (el código valida con `BOLD_SECRET_KEY`).
4. **Webhook de pruebas**: Bold permite uno por comercio; las transacciones de prueba no
   lo disparan. Usa “Probar el webhook” (pide la llave de identidad de pruebas del
   Botón de pagos). Ese evento de ejemplo no corresponde a una orden: debe responder 200
   y quedar registrado como “sin coincidencia”.
   Si el preview tiene *Deployment Protection* de Vercel, Bold recibirá 401: usa
   *Protection Bypass for Automation* o prueba en un dominio sin protección.
5. **Recorrido en Preview** con datos de prueba de Bold:
   - Aprobada: VISA `4111 1111 1111 1111` o Mastercard `5100 0100 0000 0015`
   - Rechazada: `4970 1100 0000 0062` · Fallida: `5204 7300 0000 8404`
   - PSE: “banco que aprueba / rechaza / simula error”.
   Comprueba: aprobado → “Anticipo recibido · Pendiente de revisión”; rechazado → permite
   reintentar; PSE pendiente → “Pago en proceso”; doble clic → un solo link.

Puntos de la documentación de Bold que deben confirmarse en el sandbox:

- Unidad de `expiration_date` (se envía número entero en nanosegundos).
- Si `data.metadata.reference` del webhook trae nuestra referencia o el `LNK_…` (el
  servidor acepta ambos).
- Formato de errores HTTP de la API de links.

## 6. Antes de producción (lista de verificación)

- [ ] Cuenta de Bold correcta (Medallo Tour), Botón de pagos activo y llaves de
      producción activadas/certificadas.
- [ ] `npm run bold:smoke` correcto con llaves de prueba y recorrido completo en Preview.
- [x] Base PostgreSQL de producción: se reutiliza `medallo-tour-preview` (7 tablas ya
      creadas, plan Pro, respaldos diarios activos).
- [x] Variables de Production completas (12/12, 20-dic-2026). Falta confirmar con
      `/operacion.html` después del deploy.
- [x] Webhook de producción registrado en Bold (20-dic-2026).
- [ ] Webhook de producción probado con un pago real de bajo valor y su
      anulación/devolución.
- [ ] Órdenes de prueba (`env = 'test'`) borradas justo antes de activar los pagos.
- [x] Condiciones de reserva aprobadas (términos `2026-12-20`, texto de `policyList` en
      `js/cart.js` alineado). `BOOKING_POLICY_VERSION=2026-12-20` ya está en Production.
- [x] Línea de cancelación de Santa Fe, Río Claro y Coffee: ahora dice “Cancelación con
      devolución del anticipo hasta 24 horas antes”.
- [x] Personas de operación con su propio usuario (`ADMIN_USERS`, tres usuarios con rol
      `operator`). Falta comprobar el ingreso a `/operacion.html` tras el deploy.
- [ ] `PAYMENTS_ENABLED=true` en Production.

## 7. Pendientes del negocio (no se cobran en línea)

- **Chiva Rumbera** (proveedor Pablo, anticipo 25.000/persona): falta el precio total.
  La tarjeta sigue mostrando 75.000, valor no confirmado con este proveedor.
- **Silleteros** y **Tour de Pablo**: falta confirmar proveedor y anticipo.
- **Parapente**: la tabla del proveedor (350.000 / 20.000) no corresponde a la
  modalidad publicada desde 220.000.
- **Vuelta a Oriente** (145.000 / 20.000): no está en el catálogo publicado.
- **Niños y bebés** de Santa Fe, Río Claro y Coffee: no hay anticipos definidos; la
  reserva en línea exige confirmar la edad mínima y los menores van por WhatsApp.
- **Grupos grandes**: Shopping y Noche > 4 personas, aeropuerto > 19 → cotización.
- **Río Claro en festivos**: el calendario en línea solo permite miércoles a domingo.
- **Avisos a operación**: no hay correo/WhatsApp automático al recibir un anticipo; se
  revisa en `/operacion.html` (filtro “Por revisar”).
