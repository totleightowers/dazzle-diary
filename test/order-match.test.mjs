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
