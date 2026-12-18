import test from 'node:test';
import assert from 'node:assert/strict';
import { shopById, productUrl, toRow } from '../app/core/shops.js';
import { mount } from './mount.mjs';

const shop = shopById('artisan');
const dragon = {
  id: 1, title: 'Year of the Dragon by Elora Pautrat', handle: 'year-of-the-dragon-by-elora-pautrat',
  product_type: '', vendor: 'Diamond Artisan',
  body_html: '<p>60 x 60cm Resin Square Drill</p><p>67.7 × 67.7cm Resin Round Drill</p>'
    + '<p>33 colors including &nbsp;2 Glow, 2 AB, and 1 Crystal</p><p>All diamond painting kits use glue.</p>',
  variants: [
    { id: 11, title: 'Resin Round', available: true, price: '95.00' },
    { id: 12, title: 'Resin Square', available: true, price: '95.00' }
  ],
  images: [{ src: 'https://cdn.shopify.com/example.jpg' }]
};
const link = 'https://diamondartisanshop.com/products/year-of-the-dragon-by-elora-pautrat';
const gift = { id: 2, title: 'Gift Card', handle: 'gift', variants: [{ price: '10.00' }] };

test('Diamond Artisan associates dimensions by shape, independently of listing order', () => {
  const row = toRow(shop, dragon);
  assert.equal(productUrl(row.shop, row.handle), link);
  assert.equal(row.title, 'Year of the Dragon');
  assert.equal(row.artist, 'Elora Pautrat');
  assert.equal(row.currency, 'USD');
  assert.equal(row.price, 95);
  assert.equal(row.colors, 33);
  assert.equal(row.special, '2 Glow, 2 AB, and 1 Crystal');
  assert.deepEqual(row.options.map(o => [o.shape, o.width_in, o.height_in, o.variant_id]),
    [['Round', 26.654, 26.654, '11'], ['Square', 23.622, 23.622, '12']]);
  assert.equal(toRow(shop, gift).kind, 'other');
});

test('tool packs do not duplicate a shape and missing dimensions stay unknown', () => {
  const row = toRow(shop, { ...dragon, title: '“Lake” by A. Artist - XL Hybrid Render',
    variants: [...dragon.variants, { title: 'Square Resin Drill / Tool Kit', available: true }],
    body_html: '40x 50cm Resin Square Drills 23 colours' });
  assert.equal(row.title, 'Lake - XL Hybrid Render');
  assert.equal(row.artist, 'A. Artist');
  assert.equal(row.options.length, 2);
  assert.equal(row.options[0].width_in, null);
  assert.equal(row.options[1].height_in, 19.685);
  const circle = toRow(shop, { ...dragon, variants: [{ title: 'Default Title' }],
    body_html: 'Only the round portion is charted. 50 cm Resin Square Drill 20 colors' });
  assert.equal(circle.shape, 'Square');
  assert.equal(circle.coverage, 'Partial drill');
  assert.equal(circle.width_in, null);
});

test('sync, find a local link, filter, pick a shape and review ambiguous orders', async () => {
  const m = await mount({ width: 320, products: [dragon, gift], shop: 'artisan' });
  const job = await m.sync();
  assert.equal(job.result.shops.find(s => s.shop === 'artisan').kits, 1);
  const before = m.net.length;
  const search = q => m.api('/catalogue/search?q=' + encodeURIComponent(q));
  const rows = await search(link);
  assert.deepEqual(rows.map(r => r.shape), ['Round', 'Square']);
  assert.deepEqual(await search(link.replace('diamondartisanshop.com', 'other.invalid')), []);
  assert.equal((await search('elora')).length, 2);
  assert.equal(m.net.length, before);
  const [square] = await m.api('/catalogue/browse?shop=artisan&shape=Square');
  assert.equal(square.width_in, 23.622);
  const facets = await m.api('/catalogue/facets?shop=artisan');
  assert.deepEqual(facets.shapes.sort(), ['Round', 'Square']);
  const preview = async title => (await m.api('/import/preview?shop=artisan', { method: 'POST',
    body: 'Order,Date,Total,Products\n1,18/12/2026,$95,' + title })).kits[0];
  const pending = await preview(dragon.title);
  assert.equal(pending.uncertain, true);
  assert.equal(pending.shape, null);
  assert.equal(pending.width_in, null);
  assert.equal(pending.alternatives.length, 2);
  const ordered = await preview(dragon.title + ' - Resin Square');
  assert.equal(ordered.shape, 'Square');
  assert.equal(ordered.width_in, 23.622);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"][data-i="1"]');
  assert.ok(await m.until(() => m.find('#title')));
  assert.equal(m.find('#title').value, 'Year of the Dragon');
  assert.equal(Number(m.find('#width_in').value), 23.622);
  assert.equal(m.find('#shape .opt[aria-pressed="true"]').dataset.k, 'Square');
  await m.tap('#shape [data-k="Round"]');
  assert.equal(Number(m.find('#width_in').value), 26.654);
  await m.tap('#shape [data-k="Square"]');
  assert.equal(Number(m.find('#width_in').value), 23.622);
  // The DOM shim does not derive a select value from the selected option.
  m.find('#shop').value = m.find('#shop option[selected]').value;
  await m.tap('[data-act="save"]');
  const [saved] = await m.api('/projects');
  assert.equal(saved.shop, 'artisan');
  assert.equal(saved.shape, 'Square');
  assert.equal(saved.height_in, 23.622);
  const old = await m.seed({ title: 'My copy', artist: 'Handwritten', shape: 'Round' });
  await m.api('/projects/' + old.id, { method: 'PATCH',
    body: JSON.stringify({ shop: 'artisan', dac_handle: dragon.handle }) });
  const linked = await m.api('/projects/' + old.id);
  assert.equal(linked.artist, 'Handwritten');
  assert.equal(linked.width_in, 26.654);
});
