// Idioma y tema para páginas secundarias (pedido y operación).
// Usa las mismas preferencias guardadas que la página principal (js/main.js).
const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* modo privado */ } };

export function setupPage(onLang, initialLang) {
  const params = new URLSearchParams(location.search);
  let lang = params.get('lang') === 'en' || params.get('lang') === 'es' ? params.get('lang') : (read('mt-lang') || initialLang || 'es');
  if (lang !== 'en') lang = 'es';
  const theme = read('mt-theme') === 'light' && read('mt-theme-default-version') ? 'light' : 'dark';

  const applyTheme = value => {
    if (value === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', value === 'dark' ? '#131210' : '#FCD116');
    write('mt-theme', value);
  };
  const applyLang = value => {
    lang = value;
    document.documentElement.lang = value;
    document.querySelectorAll('.lang-btn').forEach(btn => {
      const active = btn.dataset.lang === value;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    write('mt-lang', value);
    onLang(value);
  };
  applyTheme(theme);
  document.querySelectorAll('.lang-btn').forEach(btn => btn.addEventListener('click', () => applyLang(btn.dataset.lang)));
  const toggle = document.getElementById('themeToggle');
  if (toggle) toggle.addEventListener('click', () => applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'));
  applyLang(lang);
  return () => lang;
}
