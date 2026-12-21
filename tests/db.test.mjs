// Endurecimiento para Supabase y opciones de conexión a PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialize, postgresOptions } from '../api/_lib/db.js';
import { configuration } from '../api/_lib/config.js';

test('Supabase: los roles públicos no pueden leer ni escribir las tablas', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  // Supabase crea estos roles y les da permisos por defecto en public.
  await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;`);
  const adapter = { dialect: 'postgres', query: (sql, values) => pg.query(sql, values) };
  await initialize(adapter);
  await initialize(adapter); // idempotente

  const { rows } = await pg.query(`SELECT relname, relrowsecurity FROM pg_class
    WHERE relname IN ('orders','order_items','payment_attempts','payment_events','audit_log','rate_limits','travelers')`);
  assert.equal(rows.length, 7);
  assert.ok(rows.every(r => r.relrowsecurity), 'RLS activo en todas las tablas');

  for (const role of ['anon', 'authenticated']) {
    await pg.exec(`SET ROLE ${role}`);
    await assert.rejects(pg.query('SELECT * FROM orders'), /permission denied/, role);
    await assert.rejects(pg.query("INSERT INTO rate_limits(bucket, counter, expires_at) VALUES ('x', 1, 1)"), /permission denied/, role);
    await pg.exec('RESET ROLE');
  }
  // El dueño (el servidor) sigue operando.
  await pg.query("INSERT INTO rate_limits(bucket, counter, expires_at) VALUES ('x', 1, 1)");
  await pg.close();
});

test('Conexión con certificado: TLS verificado y sin parámetros ssl en la URL', () => {
  const url = 'postgresql://u:p@db.example.com:6543/postgres?sslmode=require&application_name=mt';
  assert.deepEqual(postgresOptions(url), { connectionString: url });
  const opts = postgresOptions(url, '-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----');
  assert.equal(opts.connectionString, 'postgresql://u:p@db.example.com:6543/postgres?application_name=mt');
  assert.equal(opts.ssl.rejectUnauthorized, true);
  assert.equal(opts.ssl.ca, '-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----');
});

test('En Vercel la base exige conexión cifrada', () => {
  const base = { VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: 'x.vercel.app', BOLD_IDENTITY_KEY: 'k', PAYMENTS_ENABLED: 'true' };
  const plain = configuration({ ...base, DATABASE_URL: 'postgresql://u:p@h:6543/postgres' });
  assert.ok(plain.missing.includes('DATABASE_CA_CERT'));
  assert.equal(plain.paymentsEnabled, false);
  const withCa = configuration({ ...base, DATABASE_URL: 'postgresql://u:p@h:6543/postgres', DATABASE_CA_CERT: 'pem' });
  assert.deepEqual(withCa.missing, []);
  assert.equal(withCa.paymentsEnabled, true);
  const sslUrl = configuration({ ...base, DATABASE_URL: 'postgresql://u:p@h/db?sslmode=require' });
  assert.ok(!sslUrl.missing.includes('DATABASE_CA_CERT'));
});
