import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './mount.mjs';
import { evaluate } from '../app/core/challenges.js';

test('gifted finishes contribute to artist history but not owned counts or current progress',async()=>{
  const m=await mount();
  const past=await m.seed({title:'First',status:'gifted',date_completed:'2026-01-02',artist:'Alex',drills:1000});
  const kept=await m.seed({title:'Second',status:'received',artist:'Alex',drills:500});
  const stats=await m.api('/stats');
  assert.deepEqual(stats.artistsToTry,[]);
  assert.equal(stats.currentDrills,500);
  assert.equal(stats.currentPlaced,0);
  assert.equal(stats.placed,1000);
  const rule={groups:[{mode:'all',conds:[{f:'artistOwned',op:'min',n:2}]}]};
  assert.equal(evaluate(rule,[past,kept]).eligible.length,0);
});
test('sale currency can differ from purchase currency and sparse rows cannot shrink the CSV',async()=>{
  const m=await mount();
  const headers=(await m.api('/export')).__csv.split('\n')[0];
  await m.seed({title:'Sparse',status:'wishlist'});
  const a=await m.seed({title:'Second',artist:'Artist',status:'destashed',currency:'GBP',notes:'Remember',price:20,sold_price:53.25});
  assert.equal(a.sale_currency,'GBP');
  await m.api('/projects/'+a.id,{method:'PATCH',body:{sale_currency:'USD'}});
  assert.deepEqual((await m.api('/summary')).totals.sales,[{currency:'USD',total:53.25}]);
  const csv=(await m.api('/export')).__csv;
  assert.equal(csv.split('\n')[0],headers);
  assert.match(csv,/Artist.*20.*GBP.*53.25.*USD.*Remember/);
  assert.doesNotMatch(headers,/import_key|backup_id/);
});
test('drill finder defaults to kits on hand and passes a legend row to stock without guessing quantity',async()=>{
  const m=await mount();
  for(const status of ['received','notReceived','gifted','destashed','wishlist']) {
    const kit=await m.seed({title:status,status});
    await m.api('/projects/'+kit.id+'/legend',{method:'PUT',body:{confirmed:true,text:'310|Black|X|DMC|Round|Standard|123'}});
  }
  const {results}=await m.api('/colours?q=310');
  assert.deepEqual(results.map(r=>r.status),['received']);
  assert.equal((await m.api('/colours?history=1&q=310')).results.length,5);
  await m.go('#/spares/'+results[0].id+'/0');
  for (const [id,v] of Object.entries({code:'310',system:'DMC','shape-stock':'Round',finish:'Standard',quantity:''}))
    assert.equal(m.find('#'+id).value,v);
});
