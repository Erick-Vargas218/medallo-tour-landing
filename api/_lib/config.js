// Configuración del servidor. Solo lee variables de entorno; nunca expone
// secretos al navegador. Los pagos quedan apagados si falta cualquier valor.

function parseOrigins(value) {
  return String(value || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
}

function validOrigin(origin, deployed) {
  try {
    const u = new URL(origin);
    if (u.origin !== origin) return false;
    if (u.protocol === 'https:') return true;
    return !deployed && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname);
  } catch { return false; }
}

// ADMIN_USERS="erick:operator:scrypt$...;ana:viewer:scrypt$..."
export function parseAdminUsers(value) {
  const users = new Map();
  for (const entry of String(value || '').split(';').map(s => s.trim()).filter(Boolean)) {
    const [name, role, hash] = entry.split(':');
    if (!/^[a-z0-9._-]{2,32}$/.test(name || '') || !['operator', 'viewer'].includes(role) || !/^scrypt\$/.test(hash || '')) continue;
    users.set(name, { name, role, hash });
  }
  return users;
}

export function configuration(env = process.env) {
  const deployed = Boolean(env.VERCEL) || env.NODE_ENV === 'production';
  // production | preview | development
  const stage = env.VERCEL_ENV || (deployed ? 'production' : 'development');
  const origins = parseOrigins(env.APP_ORIGIN);
  if (!deployed && origins.length === 0) origins.push('http://127.0.0.1:' + (env.PORT || 4173), 'http://localhost:' + (env.PORT || 4173));
  // En Preview, Vercel genera dominios propios del deployment y de la rama.
  if (stage === 'preview') {
    for (const host of [env.VERCEL_BRANCH_URL, env.VERCEL_URL]) if (host) origins.push('https://' + host);
  }
  const allowedOrigins = [...new Set(origins)].filter(o => validOrigin(o, deployed));

  const boldEnv = env.BOLD_ENV || 'test';
  const boldMock = env.BOLD_MOCK === 'true';
  const missing = [];
  if (allowedOrigins.length === 0) missing.push('APP_ORIGIN');
  if (deployed && !env.DATABASE_URL) missing.push('DATABASE_URL');
  // En Vercel la conexión a la base debe ir cifrada: certificado o sslmode en la URL.
  if (deployed && env.DATABASE_URL && !env.DATABASE_CA_CERT && !/[?&]sslmode=(require|verify-ca|verify-full)\b/.test(env.DATABASE_URL)) missing.push('DATABASE_CA_CERT');
  if (!['test', 'production'].includes(boldEnv)) missing.push('BOLD_ENV');
  if (boldMock && (deployed || boldEnv !== 'test')) missing.push('BOLD_MOCK(solo-local)');
  if (!boldMock && !env.BOLD_IDENTITY_KEY) missing.push('BOLD_IDENTITY_KEY');
  // El sitio de producción nunca cobra con llaves de prueba.
  if (stage === 'production' && deployed && boldEnv !== 'production') missing.push('BOLD_ENV=production');
  if (boldEnv === 'production') {
    if (!env.BOLD_SECRET_KEY) missing.push('BOLD_SECRET_KEY');
    if (!env.BOLD_MERCHANT_ID) missing.push('BOLD_MERCHANT_ID');
    if (!env.BOOKING_POLICY_VERSION) missing.push('BOOKING_POLICY_VERSION');
  }
  const minutes = Number(env.BOLD_LINK_MINUTES || 30);

  const adminUsers = parseAdminUsers(env.ADMIN_USERS);
  const adminSecret = env.ADMIN_SESSION_SECRET || '';

  return {
    deployed, stage, allowedOrigins,
    boldEnv, boldMock,
    boldKey: env.BOLD_IDENTITY_KEY || '',
    // En el ambiente de pruebas Bold firma los webhooks con una llave vacía.
    webhookSecret: boldEnv === 'test' ? '' : (env.BOLD_SECRET_KEY || ''),
    merchantId: env.BOLD_MERCHANT_ID || '',
    linkMinutes: Number.isInteger(minutes) && minutes >= 10 && minutes <= 1440 ? minutes : 30,
    policyVersion: env.BOOKING_POLICY_VERSION || (boldEnv === 'test' ? 'borrador-pruebas' : ''),
    paymentsEnabled: env.PAYMENTS_ENABLED === 'true' && missing.length === 0,
    missing,
    adminUsers, adminSecret,
    adminEnabled: adminUsers.size > 0 && adminSecret.length >= 32 && allowedOrigins.length > 0
  };
}
