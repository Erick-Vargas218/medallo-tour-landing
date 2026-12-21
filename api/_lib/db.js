// Acceso a datos. PostgreSQL en Vercel (DATABASE_URL); SQLite solo en local.
// Ambos adaptadores exponen query(sql, params) y transaction(fn) con
// parámetros $1, $2... Las sentencias usan SQL compatible con ambos motores.
import fs from 'node:fs';
import path from 'node:path';

const OPEN_ATTEMPT = "('creating','active','processing')";

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    env TEXT NOT NULL,
    lang TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    catalog_version TEXT NOT NULL,
    total INTEGER NOT NULL,
    deposit INTEGER NOT NULL,
    balance INTEGER NOT NULL,
    service_fee INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL,
    deposit_status TEXT NOT NULL,
    paid_attempt_id TEXT,
    paid_at BIGINT,
    flags TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    position INTEGER NOT NULL,
    tour_id TEXT NOT NULL,
    variant_id TEXT NOT NULL,
    people INTEGER NOT NULL,
    service_date TEXT NOT NULL,
    service_time TEXT NOT NULL,
    pickup TEXT NOT NULL,
    flight TEXT NOT NULL,
    notes TEXT NOT NULL,
    rate TEXT NOT NULL,
    total INTEGER NOT NULL,
    deposit INTEGER NOT NULL,
    balance INTEGER NOT NULL,
    service_fee INTEGER NOT NULL DEFAULT 0,
    booking_status TEXT NOT NULL,
    balance_status TEXT NOT NULL,
    balance_collected INTEGER NOT NULL DEFAULT 0,
    refund_status TEXT NOT NULL,
    refund_amount INTEGER NOT NULL DEFAULT 0,
    updated_at BIGINT NOT NULL,
    UNIQUE (order_id, position)
  )`,
  `CREATE TABLE IF NOT EXISTS payment_attempts (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    seq INTEGER NOT NULL,
    reference TEXT NOT NULL UNIQUE,
    env TEXT NOT NULL,
    amount INTEGER NOT NULL,
    bold_link TEXT UNIQUE,
    checkout_url TEXT,
    status TEXT NOT NULL,
    bold_payment_id TEXT,
    last_result TEXT,
    expires_at BIGINT,
    last_synced_at BIGINT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (order_id, seq)
  )`,
  // Un solo intento abierto por orden: evita links duplicados con doble clic.
  `CREATE UNIQUE INDEX IF NOT EXISTS attempts_one_open ON payment_attempts(order_id) WHERE status IN ${OPEN_ATTEMPT}`,
  `CREATE TABLE IF NOT EXISTS payment_events (
    id TEXT PRIMARY KEY,
    order_id TEXT,
    attempt_id TEXT,
    bold_payment_id TEXT,
    event_type TEXT NOT NULL,
    source TEXT NOT NULL,
    outcome TEXT NOT NULL,
    amount INTEGER,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    item_id TEXT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT PRIMARY KEY,
    counter INTEGER NOT NULL,
    expires_at BIGINT NOT NULL
  )`,
  // Viajeros de la reserva. La foto del pasaporte es un dato sensible: solo la
  // lee el servidor (operación con usuario autorizado) y cada consulta queda registrada.
  `CREATE TABLE IF NOT EXISTS travelers (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    position INTEGER NOT NULL,
    full_name TEXT NOT NULL,
    nationality TEXT NOT NULL,
    birth_date TEXT NOT NULL,
    photo_mime TEXT,
    photo __BINARY__,
    photo_size INTEGER NOT NULL DEFAULT 0,
    consent_version TEXT NOT NULL,
    consent_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (order_id, position)
  )`,
  'CREATE INDEX IF NOT EXISTS travelers_order_idx ON travelers(order_id)',
  'CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at)',
  'CREATE INDEX IF NOT EXISTS items_order_idx ON order_items(order_id)',
  'CREATE INDEX IF NOT EXISTS attempts_order_idx ON payment_attempts(order_id)',
  'CREATE INDEX IF NOT EXISTS events_order_idx ON payment_events(order_id)',
  'CREATE INDEX IF NOT EXISTS audit_order_idx ON audit_log(order_id)'
];

const TABLES = ['orders', 'order_items', 'payment_attempts', 'payment_events', 'audit_log', 'rate_limits', 'travelers'];

// Columnas agregadas después de la primera versión (bases ya creadas).
const ADDED_COLUMNS = [
  ['orders', 'service_fee', 'INTEGER NOT NULL DEFAULT 0'],
  ['order_items', 'service_fee', 'INTEGER NOT NULL DEFAULT 0']
];

// Supabase publica el esquema public por su API (roles anon/authenticated).
// RLS sin políticas y sin permisos deja las tablas solo para el servidor,
// que se conecta con el usuario dueño de la base.
export const POSTGRES_HARDENING = [
  ...TABLES.map(t => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`),
  `DO $$ DECLARE r text; BEGIN
     FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
         EXECUTE format('REVOKE ALL ON ${TABLES.join(', ')} FROM %I', r);
       END IF;
     END LOOP;
   END $$`
];

export async function initialize(db) {
  const binary = db.dialect === 'postgres' ? 'BYTEA' : 'BLOB';
  for (const sql of SCHEMA) await db.query(sql.replace('__BINARY__', binary));
  for (const [table, column, type] of ADDED_COLUMNS) {
    if (db.dialect === 'postgres') await db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`);
    else {
      const cols = (await db.query(`SELECT name FROM pragma_table_info('${table}')`)).rows.map(r => r.name);
      if (!cols.includes(column)) await db.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
  if (db.dialect === 'postgres') for (const sql of POSTGRES_HARDENING) await db.query(sql);
}

// pg devuelve Buffer; SQLite y PGlite, Uint8Array.
export const toBuffer = value => (value == null ? null : Buffer.isBuffer(value) ? value : Buffer.from(value));

// Con DATABASE_CA_CERT (certificado de Supabase en PEM) la conexión usa TLS
// verificando el servidor. Se quitan los parámetros ssl* de la URL porque pg
// les da prioridad sobre la opción ssl.
export function postgresOptions(url, ca = '') {
  if (!ca) return { connectionString: url };
  const u = new URL(url);
  for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) u.searchParams.delete(key);
  return { connectionString: u.toString(), ssl: { ca: ca.replace(/\\n/g, '\n'), rejectUnauthorized: true } };
}

export function isUniqueViolation(error) {
  return error && (error.code === '23505' || /UNIQUE constraint failed/i.test(error.message || ''));
}

export async function sqliteDatabase(filename = ':memory:') {
  const { DatabaseSync } = await import('node:sqlite');
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  if (filename !== ':memory:') db.exec('PRAGMA journal_mode=WAL;');

  const run = (sql, values = []) => {
    const ordered = [];
    const text = sql.replace(/\$(\d+)/g, (_, n) => { ordered.push(values[Number(n) - 1] ?? null); return '?'; });
    const stmt = db.prepare(text);
    if (/^\s*(SELECT|WITH)\b/i.test(text) || /\bRETURNING\b/i.test(text)) {
      const rows = stmt.all(...ordered).map(row => ({ ...row }));
      return { rows, rowCount: rows.length };
    }
    const result = stmt.run(...ordered);
    return { rows: [], rowCount: Number(result.changes) };
  };

  // Una sola conexión: las consultas sueltas y las transacciones se ejecutan
  // en cola para que una consulta externa nunca quede dentro de otra transacción.
  let queue = Promise.resolve();
  const enqueue = job => { const next = queue.then(job); queue = next.catch(() => {}); return next; };
  const tx = { dialect: 'sqlite', query: async (sql, values) => run(sql, values) };

  const adapter = {
    dialect: 'sqlite',
    query: (sql, values) => enqueue(async () => run(sql, values)),
    transaction: fn => enqueue(async () => {
      db.exec('BEGIN IMMEDIATE');
      try { const value = await fn(tx); db.exec('COMMIT'); return value; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    }),
    close: async () => db.close()
  };
  await initialize(adapter);
  return adapter;
}

export async function postgresDatabase(url, ca = '') {
  const pg = await import('pg');
  const { Pool, types } = pg.default || pg;
  // BIGINT (fechas en milisegundos) como número, no como texto.
  types.setTypeParser(20, value => Number(value));
  const pool = new Pool({ ...postgresOptions(url, ca), max: 3, connectionTimeoutMillis: 8000, idleTimeoutMillis: 10000 });
  return {
    dialect: 'postgres',
    query: (sql, values) => pool.query(sql, values),
    transaction: async fn => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const value = await fn({ dialect: 'postgres', query: (sql, values) => client.query(sql, values) });
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    close: () => pool.end()
  };
}

let connection;
export function database(env = process.env) {
  if (!connection) {
    connection = (async () => {
      if (env.DATABASE_URL) return postgresDatabase(env.DATABASE_URL, env.DATABASE_CA_CERT || '');
      if (env.VERCEL || env.NODE_ENV === 'production') throw new Error('DATABASE_NOT_CONFIGURED');
      return sqliteDatabase(env.DEV_DB_PATH || '.data/medallo.sqlite');
    })().catch(error => { connection = null; throw error; });
  }
  return connection;
}
