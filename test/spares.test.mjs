import test from 'node:test';
import assert from 'node:assert/strict';
import { Blob } from 'node:buffer';
import { compatible, adjust, entry } from '../app/core/spares.js';
import { mount } from './mount.mjs';
import * as db from '../app/local/idb.js';
const stock={system:'DMC',code:'3865',shape:'Square',finish:'Standard',quantity:8,unit:'drills',kind:'stock'};
test('only exact known stock can be consumed',()=>{
  for (const delta of [{shape:'Round'},{system:''},{finish:'AB'},{unit:'bags'},{code:'Z3865'}])
    assert.equal(compatible(stock,{...stock,...delta}),false);
  assert.equal(entry({...stock,unit:'unknown'}).quantity,null);
  assert.throws(()=>entry({...stock,quantity:-1}));
  assert.throws(()=>adjust({revision:1,rows:[]},{revision:0}));
});
test('partial use, retry, restore and source deletion',async()=>{
  const m=await mount({width:360});
  const kit=await m.seed({title:'Spares kit',status:'started'});
  const post=body=>m.api('/spares',{method:'POST',body});
  let state=await post({action:'add',revision:0,row:{...stock,project_id:kit.id}});
  state=await post({action:'add',revision:state.revision,row:{...stock,kind:'need',quantity:5,project_id:kit.id}});
  const use={action:'use',revision:state.revision,id:state.rows[1].id,stock:state.rows[0].id,quantity:3};
  await assert.rejects(post({...use,quantity:10}));
  const changed=await post(use);
  await assert.rejects(post(use));
  assert.deepEqual(changed.rows.map(x=>x.quantity),[5,2]);
  await m.go('#/spares/'+kit.id);
  assert.match(m.text(),/Exact matches/);
  await m.api('/projects/'+kit.id,{method:'DELETE'});
  const saved=await m.api('/spares');
  assert.equal(saved.rows.length,1);
  assert.equal(saved.rows[0].project_id,null);
  await m.api('/restore',{method:'POST',body:{projects:[kit],spares:changed}});
  const restored=await m.api('/spares');
  assert.equal(restored.rows.length,2);
  assert.notEqual(restored.rows[1].project_id,kit.id);
});

// The harness shares IndexedDB across mounts in this file.
async function blankLogbook() {
  await db.clear('projects');
  await db.clear('meta');
  return mount();
}

const post=(m,body)=>m.api('/spares',{method:'POST',body});
const restore=(m,body)=>m.api('/restore',{method:'POST',body:JSON.stringify(body)});
async function inventoryPair() {
  const m=await blankLogbook();
  const kit=await m.seed({title:'Ten drills',status:'started'});
  const row={...stock,quantity:10,project_id:kit.id};
  const first=await post(m,{action:'add',revision:0,row});
  const {revision,rows}=await post(m,{action:'add',revision:first.revision,row:{...row,kind:'need'}});
  const snapshot={projects:[kit],spares:{version:1,revision,rows}};
  const use=quantity=>post(m,{action:'use',revision,stock:rows[0].id,id:rows[1].id,quantity});
  return {m,snapshot,use};
}

test('merging an old backup twice cannot revive exhausted stock or a resolved shortage', async()=>{
  const {m,snapshot,use}=await inventoryPair();
  assert.deepEqual((await use(10)).rows,[]);
  for (const attempt of [1,2]) {
    await restore(m,snapshot);
    assert.deepEqual((await m.api('/spares')).rows,[], 'stale merge '+attempt);
  }
});

test('manual removal retires only the selected IDs, even for identical drill codes', async()=>{
  const {m,snapshot}=await inventoryPair();
  const {revision,rows:[supply,need]}=snapshot.spares;
  await post(m,{action:'remove',revision,id:supply.id});
  await restore(m,snapshot);
  const remaining=await m.api('/spares');
  assert.deepEqual(remaining.rows,[need]);
  await post(m,{action:'remove',revision:remaining.revision,id:need.id});
  const replacement={...supply,id:crypto.randomUUID()};
  const incoming={...snapshot.spares,rows:[supply,need,replacement]};
  await restore(m,{...snapshot,spares:incoming});
  assert.deepEqual((await m.api('/spares')).rows,[replacement]);
});

test('partial use keeps local amounts despite higher backup revisions or remote removal', async()=>{
  const {m,snapshot,use}=await inventoryPair();
  const partial=await use(4);
  assert.deepEqual(partial.rows.map(r=>r.quantity),[6,6]);
  const incoming={...snapshot.spares,revision:999};
  await restore(m,{...snapshot,spares:incoming});
  assert.deepEqual((await m.api('/spares')).rows,partial.rows);
  await restore(m,{...snapshot,spares:{revision:1000,rows:[],deletedIds:incoming.rows.map(r=>r.id)}});
  const current=await m.api('/spares');
  assert.deepEqual(current.rows,partial.rows);
  assert.deepEqual(current.deletedIds,[]);
});

test('exhausting just one side preserves the other side and its remaining quantity', async()=>{
  for (const index of [0,1]) {
    const {m,snapshot}=await inventoryPair();
    const {rows,revision}=snapshot.spares;
    const smaller=await post(m,{action:'set',revision,id:rows[index].id,row:{quantity:3}});
    await post(m,{action:'use',revision:smaller.revision,id:rows[1].id,stock:rows[0].id,quantity:3});
    await restore(m,snapshot);
    assert.deepEqual((await m.api('/spares')).rows,[{...rows[1-index],quantity:7}]);
  }
});

test('a legacy backup restores both rows to a blank logbook with remapped project IDs', async()=>{
  const {snapshot}=await inventoryPair();
  const fresh=await blankLogbook();
  await restore(fresh,snapshot);
  const [kit]=await fresh.api('/projects');
  assert.notEqual(kit.id,snapshot.projects[0].id);
  const expected=snapshot.spares.rows.map(row=>({...row,project_id:kit.id}));
  assert.deepEqual((await fresh.api('/spares')).rows,expected);
});

test('a full backup after consumption prevents a stale restore in a fresh logbook', async()=>{
  const {m,snapshot,use}=await inventoryPair();
  await use(10);
  // Capture the v4 file through the same streaming interface as the Android bridge.
  const chunks=[];
  let file;
  Object.assign(m.window.LogbookNative,{
    beginBackup:()=> 'downloads',
    backupText(text) { chunks.push(text); return true; },
    finishBackup() { file=new Blob(chunks); return file.size; },
    abortBackup() { assert.fail('Backup aborted'); }
  });
  await m.go('#/settings');
  await m.tap('[data-act="backup"]');
  assert.ok(await m.until(()=>file));
  const {spares}=JSON.parse(await file.text());
  assert.deepEqual(spares.rows,[]);
  const ids=snapshot.spares.rows.map(r=>r.id).sort();
  assert.deepEqual(spares.deletedIds.sort(),ids);

  const fresh=await blankLogbook();
  await fresh.go('#/settings');
  const picker=fresh.find('#restore');
  picker.files=[file];
  await picker.onchange();
  assert.equal((await fresh.api('/projects')).length,1);
  await restore(fresh,snapshot);
  const inventory=await fresh.api('/spares');
  assert.deepEqual(inventory.rows,[]);
  assert.deepEqual(inventory.deletedIds.slice().sort(),ids);
  await fresh.go('#/spares');
  assert.equal(fresh.find('#stock-list').querySelectorAll('[data-remove]').length,0);
});
