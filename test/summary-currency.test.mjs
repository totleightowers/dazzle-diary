import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './mount.mjs';
import { dacOrder, scanResult } from './dacordersfixture.mjs';

test('Summary follows the preferred currency even when another total is larger', async () => {
  const m = await mount();
  const project = { shop: 'dac', brand: 'Diamond Art Club', status: 'received', drills: 10000,
    date_ordered: '2026-05-02', currency: 'GBP' };
  await m.seed({ ...project, title: 'Finished', status: 'completed', date_completed: '2026-05-19',
    date_ordered: '2026-05-01', price: 30 });
  await m.seed({ ...project, title: 'Waiting', price: 20 });
  await m.seed({ ...project, title: 'Dollars', currency: 'USD', price: 190 });
  await m.seed({ ...project, title: 'June', date_ordered: '2026-06-11', currency: 'USD', price: 70 });
  const before = await m.api('/projects');
  const s = await m.api('/summary?year=2026&month=05');
  assert.equal(s.mainCurrency, 'GBP');
  assert.deepEqual(s.totals.spendBy.map(x => [x.currency, x.total]), [['GBP', 50], ['USD', 190]]);
  assert.equal(s.records.dearest.title, 'Finished');
  assert.equal(s.records.bestValue.title, 'Waiting');
  assert.deepEqual(s.oldestUnfinishedKits.map(x => x.title), ['Dollars', 'Waiting']);
  const stats = await m.api('/stats');
  assert.deepEqual(stats.topShops[0].spendBy, stats.spendBy);
  assert.deepEqual(stats.spendBy.map(x => x.total), [50, 260]);
  assert.equal(stats.topShops[0].spend, undefined);
  await m.go('#/summary');
  assert.match(m.all('.tile').find(x => /spent/.test(x.textContent)).textContent, /£50\.00[\s\S]*\$260\.00/);
  const headings = m.all('h3').filter(x => /oldest/i.test(x.textContent));
  assert.deepEqual(headings.map(x => x.textContent), ['10 oldest unfinished kits']);
  assert.doesNotMatch(headings[0].parentElement.textContent, /Finished/);
  assert.match(headings[0].parentElement.textContent, /Waiting/);
  await m.tap('[data-act="sumyear"][data-k="2026"]');
  await m.tap('[data-act="summonth"][data-k="06"]');
  assert.match(m.text(), /No prices in GBP/);
  assert.match(m.text(), /\$70\.00/);
  await m.api('/prefs', { method: 'PATCH', body: { currency: 'USD' } });
  assert.equal((await m.api('/summary')).mainCurrency, 'USD');
  await m.api('/prefs', { method: 'PATCH', body: { currency: 'EUR' } });
  assert.equal((await m.api('/summary?year=2026&month=05')).mainCurrency, 'GBP');
  assert.deepEqual(await m.api('/projects'), before);
});

test('DAC changes of currency require a separate confirmed choice and preserve completion', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await m.api('/prefs', { method: 'PATCH', body: { currency: 'GBP' } });
  await m.sync();
  const p = await m.seed({ title: 'Moon Eater', shop: 'dac', currency: 'GBP', price: 33,
    price_source: 'order', status: 'completed', date_completed: '2026-11-01' });
  const data = JSON.stringify(scanResult([dacOrder({ formatted_total: '$44.00 USD', financial_status: 'partially_refunded' })]));
  const preview = await m.api('/import/dac-preview', { method: 'POST', body: data });
  const kit = preview.kits[0];
  assert.equal(preview.summary.priceChanges, 0);
  assert.equal(kit.fills.order_total, undefined);
  await m.api('/import/fill', { method: 'POST', body: { kits: [kit] } });
  const row = () => m.api('/projects/' + p.id);
  assert.equal((await row()).currency, 'GBP');
  await m.go('#/import');
  await m.window.__dacOrdersDone(data);
  await m.settle();
  assert.match(m.text(), /\$44\.00 total/);
  await m.tap('[data-act="itab"][data-k="dupe"]');
  assert.equal(m.find('[data-act="importprices"]'), null);
  assert.match(m.text(), /Saved £33\.00 · Order \$44\.00/);
  m.answerConfirms(false);
  await m.tap('[data-act="importcurrency"]');
  assert.equal((await row()).price, 33);
  m.answerConfirms(true);
  await m.tap('[data-act="importcurrency"]');
  const updated = await row();
  assert.deepEqual([updated.price, updated.currency, updated.status, updated.date_completed],
    [44, 'USD', 'completed', '2026-11-01']);
  assert.deepEqual((await m.api('/summary')).oldestUnfinishedKits, []);
});
