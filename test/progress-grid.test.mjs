import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGrid, gridProgress, geometry } from '../app/core/progress-grid.js';
import { mount } from './mount.mjs';

test('sections weight edges, fractions and omitted background', () => {
  const g = makeGrid(3,3,2,2,'in');
  assert.equal(g.width, 7.62);
  assert.deepEqual(geometry(g).widths.map(n => +n.toFixed(2)), [5.08,2.54]);
  assert.equal(gridProgress({...g, cells:[50,100,null,0]}), 57.14);
  assert.equal(gridProgress({...g, cells:[null,null,null,100]}),100);
  assert.equal(makeGrid(8,9,null,3).cells.length,3);
  for (const n of [0,-5,Infinity,NaN,100000]) assert.throws(()=>makeGrid(1,n,1,1));
  for (const cells of [[], Array(4).fill(null), [0,0,0,26]]) assert.throws(()=>gridProgress({...g,cells}));
  assert.equal(gridProgress({...makeGrid(100,100,99.99,99.99),cells:[100,100,100,0]}),99.99);
});

for (const width of [360,1028]) test(`section preview, undo, save and restore at ${width}`,async () => {
  const m = await mount({width});
  const p = await m.seed({ title:'Map '+width, width_in:6,height_in:6,progress:12,status:'started' });
  const path = '/projects/'+p.id;
  await m.go('#/p/'+p.id);
  await m.tap('#track-grid');
  await m.tap('#preview-grid');
  await m.tap('[data-section="0"]');
  await m.tap('#undo-grid');
  assert.match(m.find('#grid-total').textContent,/^0%/);
  assert.equal((await m.api(path)).progress,12);
  await m.tap('[data-section="0"]');
  m.answerConfirms(true);
  await m.tap('#save-grid');
  // The write completes before the two-pane refresh finishes. Wait for the
  // saved grid's controls before checking the old slider has gone.
  assert.ok(await m.until(() => m.find('#slider')));
  const saved = await m.api(path);
  assert.equal(saved.grid.previous,12);
  assert.equal(saved.progress_history.length,2);
  assert.equal(saved.progress,gridProgress(saved.grid));
  assert.equal(!!m.find('#pct'),false);
  await assert.rejects(m.api(path,{method:'PATCH',body:{progress:20}}));
  await m.api('/restore',{method:'POST',body:JSON.stringify({projects:[{...saved,title:'Copy '+width}]})});
  assert.deepEqual((await m.api('/projects')).find(x=>x.title==='Copy '+width).grid,saved.grid);
  const done = await m.api(path,{method:'PATCH',body:{grid:{...saved.grid,cells:[100,100,100,100]}}});
  assert.equal(done.status,'completed');
  assert.ok(done.date_completed);
  const back = await m.api(path,{method:'PATCH',body:{grid:null,progress:12}});
  assert.equal(back.date_completed,done.date_completed);
  assert.equal(back.progress,12);
});
