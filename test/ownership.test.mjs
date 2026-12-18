import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './mount.mjs';
import * as db from '../app/local/idb.js';
import { currentProject, isOwned, sales } from '../app/core/ownership.js';
import { ALL_STATUSES, applyStatus, wasCompleted } from '../app/core/status.js';
import { available } from '../app/core/queue.js';
import { evaluate } from '../app/core/challenges.js';

test('legacy sale prices, notes and gifts are recognised without inventing dates', async () => {
  const m = await mount();
  assert.equal(isOwned({sold_price:0}),false);
  assert.equal(isOwned({sold_price:''}),true);
  assert.equal(isOwned({sold_price:42,disposition:'owned'}),true);
  assert.equal(currentProject({sold_price:10}).date_destashed,null);
  assert.equal(sales(['GBP','USD'].map(sale_currency=>({sale_currency,sold_price:10,disposition:'sold'}))).length,2);
  for (const [i,disposition] of ['gifted','sold','destashed'].entries()) {
    const old = {id:i+1, title:'Old '+i, status:'received', disposition, disposition_note:'Spring fair',
      disposition_on:'2026-04-23', sold_price:i ? 5 : null, sale_currency:'CAD'};
    const status = i ? 'destashed' : 'gifted';
    if (i===0) await db.put('projects',old);
    else await m.api('/restore',{method:'POST',body:{projects:[old]}});
    const row = (await m.api('/projects')).find(p=>p.title===old.title);
    assert.equal(row.status,status);
    assert.equal(row['date_'+status],old.disposition_on);
    assert.equal(available(row),false);
    assert.equal(evaluate({},[row]).eligible.length,0);
    await m.go('#/p/'+row.id+'/edit');
    assert.equal(m.find('#disposition_note').value,old.disposition_note);
    await m.tap('[data-act="save"]');
    const after = await m.api('/projects/'+row.id);
    for (const key of ['disposition','disposition_note','disposition_on','sale_currency','sold_price'])
      assert.equal(after[key],old[key],key);
    assert.equal(after.status,status);
  }
});

test('a sale removes remaining work but preserves past activity and cost', async () => {
  const m = await mount();
  const p = await m.seed({status:'started',title:'New work',drills:1000,progress:40,price:50});
  const patch = body => m.api('/projects/'+p.id,{method:'PATCH',body});
  const sold = await patch({sold_price:9,sale_currency:'USD'});
  assert.equal(sold.status,'destashed');
  assert.ok(sold.date_destashed);
  const s = await m.api('/summary');
  assert.equal(s.totals.remaining,0);
  assert.equal(s.forecast.remaining,0);
  assert.equal(s.totals.placed,400);
  assert.equal(s.totals.spendBy[0].total,50);
  const restored = await patch(applyStatus(sold,'started','2026-04-01'));
  assert.equal(restored.date_destashed,null);
  assert.equal(restored.sold_price,9);
  assert.equal(isOwned(restored),true);
  assert.equal((await m.api('/summary')).totals.remaining,600);
});

for (const width of [320,1028]) {
  test(`one status and one timeline retain a finished kit at ${width}px`, async () => {
    const m = await mount({width});
    const p = await m.seed({title:'Autumn '+width,status:'completed',date_completed:'2026-03-05',progress:100});
    const get = () => m.api('/projects/'+p.id);
    await m.go('#/p/'+p.id);
    assert.ok(!m.find('#ownership-save'));
    await m.tap('[data-act="statusmenu"]');
    assert.equal(m.all('[data-act="setstatus"]').length,9);
    assert.ok(!m.find('[data-act="setoutcome"]'));
    await m.tap('[data-act="setstatus"][data-k="gifted"]');
    assert.equal((await get()).status,'gifted');
    const date = m.find('[data-act="setdate"][data-k="date_gifted"]');
    date.value='2026-04-01';
    date.dispatchEvent({type:'change',target:date});
    await m.settle();
    const row=await get();
    assert.equal(row.date_gifted,'2026-04-01');
    assert.equal(row.date_completed,'2026-03-05');
    assert.equal(wasCompleted(row),true);
    assert.deepEqual(evaluate({},[row]).done,[row]);
    assert.ok((await m.api('/summary?year=2026&month=03')).totals.done);
    assert.equal(available(row),false);
    await m.go('#/p/'+p.id+'/edit');
    assert.equal(m.all('#status .opt').length,ALL_STATUSES.length);
    assert.equal(m.all('#sold_price').length,1);
    await m.tap('#status [data-k="destashed"]');
    assert.equal(m.find('#date_gifted').value,'');
    m.find('#date_destashed').value='2026-06-03';
    m.find('#sold_price').value='10';
    await m.tap('[data-act="save"]');
    const sale=await get();
    assert.equal(sale.date_destashed,'2026-06-03');
    assert.equal(sale.sold_price,10);
    assert.equal(sale.status,'destashed');
    assert.equal(sale.date_completed,'2026-03-05');
    assert.equal(sale.progress,100);
    await m.go('#/');
    assert.ok(m.find('[data-act="filter"][data-k="gifted"]'));
    assert.ok(m.find('[data-act="filter"][data-k="destashed"]'));
    assert.equal((await m.api('/projects?status=destashed')).some(x=>x.id===p.id),true);
  });
}
