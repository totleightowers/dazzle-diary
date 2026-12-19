import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './mount.mjs';
import { dacExport } from './xlsxfixture.mjs';
import { reconcile } from '../app/core/order-match.js';

const products=[{id:123,title:'Starry Night - Night Music',handle:'night-music',vendor:'Wanda Mumm',
  product_type:'Diamond Art Kit',variants:[{id:782,title:'13" x 18" / Square / 24,156',price:'32'}]}];
const csv='Order,Date,Total,Products\n#123,2026/05/01,£34,Starry Night - Night Music';
test('remember an imported line against an existing finished painting without changing it',async()=>{
  const m=await mount({products,width:1028});
  await m.sync();
  const a=await m.seed({title:'Starry Night',artist:'Wanda Mumm',shop:'dac',status:'completed',
    rating:4,notes:'Saved',date_completed:'2025-07-01',price:52});
  const before=await m.api('/projects/'+a.id);
  await m.go('#/import');
  await m.dropCsv(csv);
  await m.tap('[data-act="linkexisting"]');
  await m.tap('[data-match-id="'+a.id+'"]');
  const after=await m.api('/projects/'+a.id);
  for(const field of Object.keys(before)) if(field!=='updated_at') assert.deepEqual(after[field],before[field],field);
  const again=await m.api('/import/preview',{method:'POST',body:csv});
  assert.equal(again.kits[0].duplicateId,a.id);
  assert.equal(again.summary.newKits,0);
  assert.equal(m.find('[data-act="commit"]').disabled,true);
});
test('two physical copies on one order have independent selections, prices and durable order keys',async()=>{
  const m=await mount({products});
  await m.sync();
  const file=dacExport([{ref:'#124',serial:46289,items:[{name:products[0].title,original:45.01,qty:2}]}]);
  const preview=()=>m.api('/import/preview',{method:'POST',body:new Uint8Array(file).buffer});
  const {kits}=await preview();
  assert.equal(kits.length,2);
  assert.notEqual(kits[0].key,kits[1].key);
  assert.deepEqual(kits.map(k=>k.price),[22.51,22.5]);
  assert.equal(kits.some(k=>k.duplicate),false);
  for(const inserted of [2,0]){
    const {job}=await m.api('/import/commit',{method:'POST',body:{kits}});
    assert.ok(await m.until(async()=> (await m.api('/jobs/'+job)).state==='done'));
    assert.equal((await m.api('/jobs/'+job)).result.inserted,inserted);
  }
  const again=await preview();
  assert.equal(again.summary.newKits,0);
  assert.equal(new Set(again.kits.map(k=>k.duplicateId)).size,2);
});
test('a renamed listing matches by handle without conflating shops, shapes or orders',()=>{
  const line={title:'Starry Night - Night Music',shop:'dac',handle:'night-music',shape:'Square',orderRef:'#7',key:'x'};
  const row={id:1,title:'Starry Night',shop:'dac',dac_handle:'night-music',shape:'Square'};
  for (const change of [{shop:'artisan'},{shape:'Round'},{order_ref:'#8'},{}]){
    reconcile([line],[{...row,...change}]);
    assert.equal(line.duplicate,!Object.keys(change).length);
  }
  const repeat={...line,orderRef:'#8',key:'y'};
  reconcile([line,repeat],[row]);
  assert.ok(!line.duplicate && !repeat.duplicate && line.reviewMatch && repeat.reviewMatch);
});

test('a second order for the same painting requires confirmation, preserves the original, and can be undone',async()=>{
  const {dacOrder,orderLine,scanResult}=await import('./dacordersfixture.mjs');
  const title="The Painter's Garden";
  const m=await mount({products:[{...products[0],title,handle:'garden'}],width:1028});
  await m.sync();
  const saved=await m.seed({title,shop:'dac',dac_handle:'garden',status:'received',shape:'Square',
    order_ref:'#701',order_total:31,price:31,price_source:'order',currency:'GBP',notes:'Keep',date_ordered:'2026-09-24'});
  const order=name=>dacOrder({name,lines:[orderLine(title)]});
  const scan=refs=>JSON.stringify(scanResult(refs.map(order)));
  const preview=refs=>m.api('/import/dac-preview',{method:'POST',body:scan(refs)});
  const before=await m.api('/projects/'+saved.id);
  const extra=(await preview(['#702'])).kits[0];
  assert.ok(!extra.duplicate && extra.reviewMatch);
  for(const keepOrder of [undefined,'#999']){
    await assert.rejects(m.api('/import/link',{method:'POST',body:{id:saved.id,kit:extra,keepOrder}}));
  }
  await m.go('#/import');
  await m.window.__dacOrdersDone(scan(['#702','#701']));
  await m.tap('[data-act="linkexisting"]');
  assert.equal(m.find('[data-act="commit"]').disabled,true);
  assert.ok(await m.until(()=>m.find('#match-query')),m.text().slice(-800));
  const search=m.find('#match-query');
  search.value='The painter’s';
  search.oninput();
  const button='[data-match-id="'+saved.id+'"]';
  assert.match(m.find(button).textContent,/Different order/);
  m.answerConfirms(false);
  await m.tap(button);
  assert.match(m.confirms.at(-1),/#702.*#701/);
  assert.deepEqual(await m.api('/projects/'+saved.id),before);
  m.answerConfirms(true);
  await m.tap(button);
  const after=await m.api('/projects/'+saved.id);
  for (const field of Object.keys(before)) if(field!=='updated_at') assert.deepEqual(after[field],before[field],field);
  assert.equal(after.extra_orders.length,1);
  for(const refs of [['#701','#702'],['#702','#701'],['#702']]){
    const res=await preview(refs);
    assert.equal(res.summary.newKits,0);
    assert.equal(res.kits.filter(k=>k.extraOrder).length,1);
    assert.ok(res.kits.every(k=>k.duplicateId===saved.id));
    const k=res.kits.find(x=>x.extraOrder);
    assert.equal(k.orderRef,'#702');
    assert.ok(!k.fills && !k.priceUpdate);
    for(const endpoint of ['prices','fill']) await m.api('/import/'+endpoint,{method:'POST',body:{kits:[k]}});
    assert.deepEqual(await m.api('/projects/'+saved.id),after);
  }
  const {job}=await m.api('/import/commit',{method:'POST',body:{kits:[extra]}});
  assert.ok(await m.until(async()=> (await m.api('/jobs/'+job)).state==='done'));
  assert.equal((await m.api('/jobs/'+job)).result.inserted,0);
  await m.tap('[data-act="undoextra"]');
  assert.equal(m.find('[data-act="commit"]').disabled,true);
  assert.equal((await preview(['#701','#702'])).summary.newKits,1);
  assert.equal((await m.api('/projects/'+saved.id)).order_ref,'#701');
  await m.tap('[data-act="pick"]');
  assert.equal(m.find('[data-act="commit"]').disabled,false);
});

test('a confirmed extra order never absorbs another quantity or changes a saved primary key',async()=>{
  const {canConfirmOtherOrder}=await import('../app/core/order-match.js');
  const row={id:10,shop:'dac',dac_handle:'kit',order_ref:'#1',shape:'Square',status:'started',import_key:'first'};
  const line={shop:'dac',handle:'kit',orderRef:'#2',shape:'Square',key:'second'};
  assert.ok(canConfirmOtherOrder(row,line));
  for (const change of [{shop:'artisan'},{shape:'Round'},{handle:'another'},{orderRef:'1'},{orderRef:''}]){
    assert.ok(!canConfirmOtherOrder(row,{...line,...change}));
  }
  row.extra_orders=[{ref:'#2',key:'second'}];
  const kits=[{...line,key:'third'},line,{...line,key:'first',orderRef:'#1'}];
  reconcile(kits,[row]);
  assert.deepEqual(kits.map(k=>k.duplicateId),[null,10,10]);
  assert.equal(canConfirmOtherOrder(row,kits[0]),false);
  assert.equal(row.import_key,'first');
});
