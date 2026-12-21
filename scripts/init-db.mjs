// Crea las tablas (idempotente). En producción: DATABASE_URL=... npm run db:init
import { database, initialize } from '../api/_lib/db.js';

const db = await database();
await initialize(db);
const { rows } = await db.query('SELECT COUNT(*) AS n FROM orders');
console.log(`Base de datos lista (${db.dialect}). Órdenes existentes: ${rows[0].n}`);
await db.close();
