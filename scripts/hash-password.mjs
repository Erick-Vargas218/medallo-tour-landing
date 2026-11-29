// Genera la entrada de ADMIN_USERS para una persona de operación.
// Uso: npm run admin:password -- <usuario> <operator|viewer>
// La contraseña se escribe sin mostrarse en pantalla y nunca se guarda.
import readline from 'node:readline';
import { hashPassword } from '../api/_lib/auth.js';

const [user, role = 'operator'] = process.argv.slice(2);
if (!/^[a-z0-9._-]{2,32}$/.test(user || '') || !['operator', 'viewer'].includes(role)) {
  console.error('Uso: npm run admin:password -- <usuario en minúsculas> <operator|viewer>');
  process.exit(1);
}

function ask(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = text => { if (text.includes(question)) process.stdout.write(text); };
    rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

const password = await ask('Contraseña (mínimo 12 caracteres): ');
const again = await ask('Repite la contraseña: ');
if (password !== again) { console.error('Las contraseñas no coinciden.'); process.exit(1); }
const hash = await hashPassword(password);
console.log('\nAgrega esta entrada a ADMIN_USERS (separa varias personas con ";"):\n');
console.log(`${user}:${role}:${hash}`);
