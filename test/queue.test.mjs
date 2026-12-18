import test from 'node:test';
import assert from 'node:assert/strict';
import {schedule,mergeQueue} from '../app/core/queue.js';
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
