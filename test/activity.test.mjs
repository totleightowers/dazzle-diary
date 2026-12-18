import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './mount.mjs';
import {makeGrid} from '../app/core/progress-grid.js';

test('only live work can be timed and a running session requires a decision before transfer',async()=>{
  const m=await mount();
  for (const status of ['wishlist','notReceived','completed','abandoned','destashed','gifted']){
    const kit=await m.seed({title:status,status});
    await assert.rejects(m.api('/timer',{method:'POST',body:{project_id:kit.id}}),/timed/);
    await m.go('#/p/'+kit.id);
    assert.equal(m.find('[data-act="starttimer"]'),null);
    assert.equal((await m.api('/projects/'+kit.id)).status,status);
  }
  const kit=await m.seed({title:'New start',status:'received'});
  await m.api('/queue/'+kit.id,{method:'PUT'});
  await m.go('#/p/'+kit.id);
  await m.tap('[data-act="starttimer"]');
  assert.equal((await m.api('/projects/'+kit.id)).status,'started');
  assert.equal((await m.api('/queue')).length,0);
  await assert.rejects(m.api('/projects/'+kit.id,{method:'PATCH',body:{status:'gifted'}}),/Stop/);
  await m.go('#/');
  assert.match(m.text(),/Timing · New start/);
  await m.api('/timer',{method:'DELETE'});
});

test('a mark advances a received kit and drafts survive rating changes',async()=>{
  const m=await mount();
  const kit=await m.seed({title:'First marks',status:'received'});
  const grid=makeGrid(20,20,10,10);
  const patch=body=>m.api('/projects/'+kit.id,{method:'PATCH',body});
  await m.api('/queue/'+kit.id,{method:'PUT'});
  assert.equal((await patch({grid})).status,'received');
  await m.go('#/p/'+kit.id);
  await m.tap('[data-section="0"]');
  await m.tap('[data-act="setrating"][data-k="4"]');
  assert.match(m.find('[data-section="0"]').textContent,/100/);
  await m.tap('#save-grid');
  const now=await m.api('/projects/'+kit.id);
  assert.equal(now.progress,25);
  assert.ok(now.date_started);
  assert.equal(now.status,'started');
  assert.equal((await m.api('/queue')).length,0);
});

test('a slider finish updates the screen and a correction reopens only with consent',async()=>{
  const m=await mount();
  const kit=await m.seed({title:'A mistake',status:'started',progress:90});
  await m.go('#/p/'+kit.id);
  async function slide(v) {
    const slider=m.find('#pct');
    slider.value=String(v);
    slider.oninput({target:slider});
    await new Promise(r=>setTimeout(r,600));
  }
  await slide(100);
  assert.match(m.find('.statuspill').textContent,/Completed/);
  m.answerConfirms(false);
  await slide(60);
  assert.equal((await m.api('/projects/'+kit.id)).progress,100);
  m.answerConfirms(true);
  await slide(60);
  const saved=await m.api('/projects/'+kit.id);
  assert.equal(saved.status,'started');
  assert.equal(saved.date_completed,null);
});

test('saving Details keeps the everyday fields and flushes pending progress and notes',async()=>{
  const m=await mount();
  const kit=await m.seed({title:'Busy',status:'received',price:15,currency:'CAD',rating:4});
  const path='#/p/'+kit.id;
  await m.go(path);
  const notes=m.find('#notes'), slider=m.find('#pct');
  notes.value='Before leaving'; notes.oninput();
  slider.value='31'; slider.oninput({target:slider});
  await m.go(path+'/edit');
  assert.ok(m.find('#corrections'));
  for (const id of ['notes','rating','price']) assert.equal(m.find('#'+id),null);
  m.find('#title').value='Busy again';
  await m.tap('[data-act="save"]');
  const saved=await m.api('/projects/'+kit.id);
  assert.deepEqual([saved.title,saved.notes,saved.progress,saved.status,saved.rating,saved.price,saved.currency],
    ['Busy again','Before leaving',31,'started',4,15,'CAD']);
});

test('a new tag and location survive a rating change and can be assigned together',async()=>{
  const m=await mount();
  const kit=await m.seed({title:'Shelf test',status:'received'});
  await m.go('#/p/'+kit.id);
  m.find('#assign-tag').value='Night sky';
  m.find('#storage').value='Shelf 1';
  m.find('#storage').oninput();
  await m.tap('[data-act="setrating"][data-k="3"]');
  await m.tap('#save-tags');
  const saved=await m.api('/projects/'+kit.id);
  assert.equal(saved.location,'Shelf 1');
  const tag=(await m.api('/tags')).find(t=>t.name==='Night sky');
  assert.deepEqual(saved.tags,[tag.id]);
});

test('manual status changes cannot queue partial work or silently complete a reopened kit', async()=>{
  const m=await mount();
  const kit=await m.seed({title:'Correction',status:'started',progress:40});
  const patch=body=>m.api('/projects/'+kit.id,{method:'PATCH',body});
  await assert.rejects(patch({status:'received'}),/0%/);
  await patch({progress:100});
  await assert.rejects(patch({status:'started'}),/100%/);
  assert.equal((await patch({progress:0,status:'received'})).status,'received');
});
