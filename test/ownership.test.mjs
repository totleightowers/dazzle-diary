import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './mount.mjs';
import {isOwned,sales,disposition} from '../app/core/ownership.js';
import {available} from '../app/core/queue.js';
import {evaluate} from '../app/core/challenges.js';
test('original sale records still count and currencies stay separate',()=>{
  assert.equal(isOwned({sold_price:42}),false);
  assert.equal(isOwned({sold_price:0}),false);
  assert.equal(isOwned({sold_price:''}),true);
  assert.equal(disposition({disposition:'sold'}),'destashed');
  assert.equal(disposition({disposition:'destashed'}),'destashed');
  assert.equal(isOwned({sold_price:42,disposition:'owned'}),true);
  assert.equal(isOwned({status:'wishlist'}),false);
  assert.equal(available({disposition:'gifted'}),false);
  const sold=['GBP','USD'].map(sale_currency=>({sale_currency,sold_price:10,disposition:'sold'}));
  assert.equal(sales(sold).length,2);
  assert.equal(evaluate({},[{id:1,status:'received',sold_price:10}]).eligible.length,0);
});
test('disposition preserves activity, cost and dates but removes current work',async()=>{
  const m=await mount({width:360});
  const p=await m.seed({status:'started',title:'Gift',drills:1000,progress:40,price:50});
  const patch=body=>m.api('/projects/'+p.id,{method:'PATCH',body});
  const gift=await patch({disposition:'gifted'});
  assert.equal(gift.status,'started');
  const s=await m.api('/summary');
  assert.equal(s.totals.remaining,0);
  assert.equal(s.forecast.remaining,0);
  assert.equal(s.totals.placed,400);
  assert.equal(s.totals.spendBy[0].total,50);
  await patch({disposition:'owned',progress:100});
  const sold=await patch({disposition:'sold',sold_price:9,sale_currency:'USD'});
  assert.equal(sold.status,'completed');
  assert.ok(sold.date_completed);
  await m.api('/restore',{method:'POST',body:{projects:[{...sold,id:99,title:'Another'}]}});
  assert.equal((await m.api('/summary')).totals.sales[0].total,18);
  await m.go('#/p/'+p.id);
  assert.match(m.find('.statuspill').textContent,/Completed · Destashed/);
  assert.ok(!m.find('#ownership-save'));
});

for (const width of [320, 1028]) {
  test(`transfer status and timeline keep the original completion at ${width}`, async () => {
    const m = await mount({width});
    const p = await m.seed({title:'Autumn '+width, status:'completed', date_completed:'2026-03-05', progress:100});
    await m.go('#/p/'+p.id);
    const choose = async k => {
      await m.tap('[data-act="statusmenu"]');
      await m.tap(`[data-act="setoutcome"][data-k="${k}"]`);
    };
    await choose('gifted');
    const date = m.find('[data-act="setdate"][data-k="disposition_on"]');
    assert.match(date.parentElement.textContent,/Gifted/);
    date.value = '2026-04-01';
    date.dispatchEvent({type:'change',target:date});
    await m.settle();
    const saved = () => m.api('/projects/'+p.id);
    assert.equal((await saved()).disposition_on,'2026-04-01');
    await choose('destashed');
    const row = await saved();
    assert.equal(row.disposition_on,'2026-04-01');
    assert.equal(row.date_completed,'2026-03-05');
    assert.equal(row.progress,100);
    assert.equal(row.status,'completed');
    assert.equal(row.sold_price ?? null,null);
    await choose('owned');
    assert.equal((await saved()).disposition_on,null);
    assert.equal((await saved()).date_completed,'2026-03-05');
    await m.go('#/p/'+p.id+'/edit');
    assert.equal(m.all('#sold_price').length,1);
    await m.tap('#outcome [data-k="destashed"]');
    m.find('#disposition_on').value = '2026-06-03';
    m.find('#sold_price').value = '10';
    await m.tap('[data-act="save"]');
    assert.equal((await saved()).disposition_on,'2026-06-03');
    assert.equal((await saved()).sold_price,10);
  });
}

test('restoring a previous sale keeps the original note, currency, date and amount', async () => {
  const m = await mount();
  const title = 'Archived sale';
  const old = {title, status:'received', disposition:'sold', disposition_note:'Spring fair',
    disposition_on:'2026-04-23', sold_price:5, sale_currency:'CAD'};
  await m.api('/restore',{method:'POST',body:{projects:[{...old,id:788}]}});
  const row = (await m.api('/projects')).find(p=>p.title===title);
  await m.go('#/p/'+row.id+'/edit');
  assert.equal(m.find('#disposition_note').value,old.disposition_note);
  assert.equal(m.find('#outcome [aria-pressed="true"]').dataset.k,'destashed');
  await m.tap('[data-act="save"]');
  const after = await m.api('/projects/'+row.id);
  for (const key of Object.keys(old)) assert.equal(after[key],old[key],key);
});
