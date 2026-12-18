import test from 'node:test';
import assert from 'node:assert/strict';
import {schedule,mergeQueue} from '../app/core/queue.js';
import * as db from '../app/local/idb.js';
import {mount} from './mount.mjs';
test('earliest start, unavailable kits, unknown pace and deadlines',()=>{
  const rows=[{id:1,earliest:'2026-01-05',deadline:'2026-01-08'},{id:2,status:'completed'},{id:3},{id:4}];
  const a=schedule(rows,rows,{1:{hours:5},4:{hours:2}},7,'2026-01-01');
  assert.equal(a[0].end,'2026-01-10');
  assert.equal(a[0].late,true);
  assert.equal(a[1].unavailable,true);
  assert.equal(a[2].start,a[0].end);
  assert.equal(a[3].end,null);
  assert.deepEqual(mergeQueue([],rows,new Map([[1,90]]) ),[{...rows[0],id:90}]);
});
test('queue reorder and deletion preserve actual status',async()=>{
  const m=await mount({width:1028});
  const a=await m.seed({title:'A',status:'received'}), b=await m.seed({title:'B',status:'received'});
  await m.api('/queue',{method:'PUT',body:{items:[a,b]}});
  await m.go('#/queue');
  await m.tap('[data-step="1"]');
  assert.equal((await m.api('/queue'))[0].id,b.id);
  assert.equal((await m.api('/projects/'+b.id)).status,'received');
  await m.api('/projects/'+b.id,{method:'DELETE'});
  assert.equal((await m.api('/queue')).length,1);
});

for (const width of [320,1028]) {
  test('a painting only manages its own membership at '+width+'px',async()=>{
    const m=await mount({width});
    const first=await m.seed({title:'First',status:'received'});
    const next=await m.seed({title:'Next',status:'started',progress:35});
    const plan={id:first.id,earliest:'2026-05-01',deadline:'2026-06-30'};
    await m.api('/queue',{method:'PUT',body:{items:[plan]}});
    const path='#/p/'+next.id;
    await m.go(path);
    assert.equal(m.find('#queue-membership').textContent,'Add to queue');
    assert.equal(m.find('#queue-week'),null);
    assert.equal(m.find('.tool-actions [data-go="#/queue"]'),null);
    m.find('#storage').value='Unsaved shelf';
    await m.tap('#queue-membership');
    assert.equal(m.find('#storage').value,'Unsaved shelf');
    assert.equal(m.find('#queue-membership').textContent,'Remove from queue');
    await m.api('/queue/'+next.id,{method:'PUT'});
    const items=await m.api('/queue');
    assert.equal(items.length,2);
    assert.deepEqual(items[0],plan);
    assert.equal(items[1].id,next.id);
    assert.equal(globalThis.location.hash,path);
    await m.go('#/');
    assert.equal(m.all('[data-go="#/queue"]').length,1);
    await m.tap('[data-go="#/queue"]');
    assert.ok(await m.until(()=>m.find('#queue-week')));
    assert.equal(m.all('[data-place]').length,2);
    await m.go(path);
    await m.tap('#queue-membership');
    assert.deepEqual(await m.api('/queue'),[plan]);
    assert.equal(m.find('#queue-membership').textContent,'Add to queue');
    const after=await m.api('/projects/'+next.id);
    assert.equal(after.status,'started');
    assert.equal(after.progress,35);
    assert.equal(after.date_started,next.date_started);
  });
}

test('completed or abandoned kits can leave the queue but cannot be added again',async()=>{
  const m=await mount();
  for(const status of ['completed','abandoned']) {
    const p=await m.seed({title:status,status:'received'});
    await m.api('/queue/'+p.id,{method:'PUT'});
    await m.api('/projects/'+p.id,{method:'PATCH',body:{status}});
    await m.go('#/p/'+p.id);
    assert.equal(m.find('#queue-membership').textContent,'Remove from queue');
    await m.tap('#queue-membership');
    assert.equal(m.find('#queue-membership'),null);
    await assert.rejects(m.api('/queue/'+p.id,{method:'PUT'}),/unfinished/);
  }
});

test('giving away or destashing a painting removes its plan without changing other plans',async()=>{
  const m=await mount();
  const a=await m.seed({title:'First',status:'started'});
  const b=await m.seed({title:'Last',status:'onHold'});
  const plans=[{id:a.id,earliest:'',deadline:'2027-02-11'},{id:b.id,earliest:'2027-03-01',deadline:''}];
  for (const body of [{status:'gifted'},{status:'destashed'},{sold_price:0},{status:'wishlist'}]) {
    const p=await m.seed({title:'Leaving '+JSON.stringify(body),status:'received'});
    const stale=[plans[0],{id:p.id},plans[1]];
    await m.api('/queue',{method:'PUT',body:{items:stale}});
    assert.equal((await m.api('/queue')).length,3);
    await m.api('/projects/'+p.id,{method:'PATCH',body});
    assert.deepEqual(await db.get('meta','queue'),plans);
    await m.go('#/p/'+p.id);
    assert.equal(m.find('#queue-membership'),null);
    await assert.rejects(m.api('/queue/'+p.id,{method:'PUT'}),/unfinished/);
    assert.deepEqual(await m.api('/queue',{method:'PUT',body:{items:stale}}),plans);
    await m.api('/projects/'+p.id,{method:'PATCH',body:{status:'received'}});
    assert.deepEqual(await m.api('/queue'),plans);
  }
});

test('queue reads and restores remove legacy sales and gifts, including existing plans',async()=>{
  const m=await mount();
  const a=await m.seed({title:'Keep',status:'started'});
  const b=await m.seed({title:'Gift',status:'received'});
  const sold=await db.put('projects',{title:'Sale',status:'started',sold_price:4});
  const keep={id:a.id,earliest:'',deadline:'2027-01-21'};
  await db.put('meta',[{id:sold},keep,{id:b.id}],'queue');
  assert.deepEqual(await m.api('/queue'),[keep,{id:b.id}]);
  assert.deepEqual(await db.get('meta','queue'),[keep,{id:b.id}]);
  await m.api('/restore',{method:'POST',body:{
    projects:[{id:99,title:'Gift',status:'received',disposition:'gifted'},
              {id:98,title:'Sale',status:'started',sold_price:4},
              {id:97,title:'New kit',status:'received'}],
    queue:[{id:99},{id:98},{id:97,deadline:'2027-02-22'}]
  }});
  const kit=(await m.api('/projects')).find(x=>x.title==='New kit');
  assert.deepEqual(await db.get('meta','queue'),[keep,{id:kit.id,earliest:'',deadline:'2027-02-22'}]);
  await m.go('#/queue');
  assert.equal(m.all('[data-place]').length,2);
  assert.doesNotMatch(m.find('#queue-rows').textContent,/Gift|Sale/);
});
