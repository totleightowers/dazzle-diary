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

test('confirmed DAC reload repairs matched orders only and keeps the saved history', async()=>{
  const m=await mount();
  for(const p of await m.api('/projects')) await m.api('/projects/'+p.id,{method:'DELETE'});
  await m.api('/prefs',{method:'PATCH',body:{currency:'GBP'}});
  await m.sync();
  const kit={title:'Moon Eater',shop:'dac',currency:'USD',price:44,order_total:44,
    price_source:'order',status:'completed',date_completed:'2026-11-10',notes:'Keep'};
  const rows=[];
  for(const [i,delta] of [{},{price:45,order_total:45},{price_source:'you'},{shipping:7},{}].entries())
    rows.push(await m.seed({...kit,order_ref:'#'+(i+1),...delta}));
  const scan=JSON.stringify(scanResult(rows.slice(0,4).map(r=>dacOrder({name:r.order_ref}))));
  const read=()=>Promise.all(rows.map(r=>m.api('/projects/'+r.id)));
  const before=await read();
  await m.go('#/import');
  await m.window.__dacOrdersDone(scan);
  assert.match(m.text(),/DAC reported 4 orders in GBP/);
  await m.tap('[data-act="itab"][data-k="dupe"]');
  assert.match(m.text(),/Reload 2 DAC prices in GBP/);
  m.answerConfirms(false);
  await m.tap('[data-act="dacprices"]');
  assert.deepEqual(await read(),before);
  m.answerConfirms(true);
  await m.tap('[data-act="dacprices"]');
  const after=await read();
  for(const [i,r] of after.entries()){
    if(i>=2) assert.deepEqual(r,before[i]);
    else assert.deepEqual(r,{...before[i],currency:'GBP',price:44,order_total:44,updated_at:r.updated_at});
  }
  const summary=await m.api('/summary');
  assert.equal(summary.mainCurrency,'GBP');
  assert.equal(summary.totals.spendBy[0].total,88);
  await m.go('#/p/'+rows[0].id);
  assert.match(m.text(),/£44\.00/);
  assert.doesNotMatch(m.text(),/\$44\.00/);
});

test('a USD-labelled DAC scan keeps its currency unless the painter confirms GBP for this scan',async()=>{
  const m=await mount();
  for(const p of await m.api('/projects')) await m.api('/projects/'+p.id,{method:'DELETE'});
  await m.sync();
  const p=await m.seed({title:'Moon Eater',shop:'dac',currency:'USD',price:44,price_source:'order',
    order_ref:'#123',order_total:44,status:'started'});
  const data=JSON.stringify(scanResult([dacOrder({formatted_total:'$44.00 USD'})]));
  await m.go('#/import');
  await m.window.__dacOrdersDone(data);
  assert.match(m.text(),/DAC reported 1 order in USD/);
  m.answerConfirms(false);
  await m.tap('[data-act="dacscanunit"]');
  assert.match(m.text(),/DAC reported 1 order in USD/);
  m.answerConfirms(true);
  await m.tap('[data-act="dacscanunit"]');
  assert.equal((await m.api('/projects/'+p.id)).currency,'USD');
  assert.match(m.text(),/DAC reported 1 order in USD/);
  assert.match(m.text(),/Using GBP for the USD orders/);
  await m.tap('[data-act="itab"][data-k="dupe"]');
  await m.tap('[data-act="dacprices"]');
  assert.equal((await m.api('/projects/'+p.id)).currency,'GBP');
  await m.go('#/import');
  await m.window.__dacOrdersDone(data);
  assert.match(m.text(),/DAC reported 1 order in USD/);
  await m.tap('[data-act="itab"][data-k="dupe"]');
  assert.equal(m.find('[data-act="dacprices"]'),null);
});
