// Los precios publicados en la página deben coincidir con el catálogo que cobra el servidor.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tourById, bookableTours } from '../js/catalog.js';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
const es = n => n.toLocaleString('es-CO').replace(/,/g, '.');

function cardPrice(id) {
  const block = html.split('<article').find(a => a.includes(`data-tour="${id}"`));
  return Number(block.match(/class="tour-price">(?:<small[^>]*>[^<]*<\/small>\s*)?\$([\d.]+)/)[1].replace(/\./g, ''));
}

test('Precio de cada tarjeta = precio mínimo del catálogo', () => {
  for (const tour of bookableTours()) {
    const min = Math.min(...tour.variants.flatMap(v => v.tiers || [v]).map(r => r.total));
    assert.equal(cardPrice(tour.id), min, tour.id);
  }
});

test('Tablas por grupo de las fichas = tramos del catálogo', () => {
  for (const id of ['shu', 'shop', 'noche']) {
    for (const tier of tourById(id).variants[0].tiers) {
      const row = `['$${es(tier.total)}', `;
      assert.ok(main.includes(row), `${id}: total ${tier.total}`);
      assert.ok(main.includes(`['$${es(tier.deposit)}', `), `${id}: anticipo ${tier.deposit}`);
      assert.ok(main.includes(`['$${es(tier.total - tier.deposit)}', `), `${id}: saldo ${tier.total - tier.deposit}`);
    }
  }
  assert.ok(!main.includes('Desde $85.000'), 'sin la oferta anterior de 85.000 por persona');
  assert.ok(!html.includes('$85.000'), 'sin la oferta anterior de 85.000 en tarjetas');
});

test('Páginas cargan el carrito y los estilos', () => {
  assert.ok(html.includes('<script type="module" src="js/cart.js"></script>'));
  for (const page of ['index.html', 'pedido.html', 'operacion.html']) {
    assert.ok(fs.readFileSync(new URL('../' + page, import.meta.url), 'utf8').includes('css/commerce.css'), page);
  }
});
