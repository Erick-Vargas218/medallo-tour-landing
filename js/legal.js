// Términos y condiciones: idioma y tema compartidos con el resto del sitio.
// El enlace #datos lleva a la política de datos en el idioma activo.
import { setupPage } from './page.js';

setupPage(lang => {
  document.title = lang === 'en' ? 'Terms and conditions — Medallo Tour' : 'Términos y condiciones — Medallo Tour';
  if (location.hash === '#datos' && lang === 'en') document.getElementById('datos-en')?.scrollIntoView();
});
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
