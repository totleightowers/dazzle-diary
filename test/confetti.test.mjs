import test from 'node:test';
import assert from 'node:assert/strict';
import {analyse} from '../app/core/confetti.js';
import {makeGrid} from '../app/core/progress-grid.js';
import * as db from '../app/local/idb.js';
import {mount} from './mount.mjs';
test('orthogonal metrics on known symbols',()=>{
  const uniform=analyse('A A\nA A').total;
  assert.equal(uniform.switches,0);
  assert.equal(uniform.entropy,0);
  assert.equal(uniform.small,0);
  const check=analyse('A B\nB A').total;
  assert.equal(check.switches,1);
  assert.equal(check.entropy,1);
  assert.equal(check.small,1);
  assert.equal(analyse('A A\nB B').total.switches,.5);
  assert.equal(analyse('A A B\nA A B').total.small,1/3);
});
test('unequal edges, blank and unknown denominators',()=>{
  const grid=makeGrid(3,2,2,2);
  const chart=analyse('A A B\n? . C',grid);
  assert.equal(chart.sections[0].coverage,2/3);
  assert.equal(chart.sections[1].switches,1);
  grid.cells[1]=null;
  assert.equal(analyse('A A B\n? . C',grid).total.edges,1);
  assert.equal(analyse('? .').total.switches,null);
  assert.equal(analyse(''),null);
  assert.throws(()=>analyse('x '.repeat(100001)));
  assert.throws(()=>analyse('A B\nC'));
});

test('confetti preview requires a full-size local shop original, including direct navigation',async()=>{
  const m=await mount({width:320});
  const p=await m.seed({title:'Chart',colors:77,status:'received',cover_hifi:3,cover:'own-kept.jpg',
    covers:JSON.stringify(['own-kept.jpg','kit-full2.jpg','kit-full3.jpg','https://shop.example/kit-full3.jpg'])});
  m.files.set('covers/own-kept.jpg','personal');
  m.files.set('covers/kit-full2.jpg','old');
  await m.go('#/p/'+p.id);
  assert.equal(m.find('[data-go="#/chart/'+p.id+'"]'),null);
  await m.go('#/chart/'+p.id);
  assert.match(m.text(),/full-size shop picture/);
  assert.equal(m.find('#symbols'),null);
  assert.equal(m.find('#render-preview'),null);
  m.files.set('covers/kit-full3.jpg','original');
  await m.go('#/p/'+p.id);
  assert.equal(m.find('[data-go="#/chart/'+p.id+'"]'),null);
  await m.go('#/chart/'+p.id);
  assert.match(m.text(),/at least two distinct colour swatches/);
  assert.equal(m.find('#render-preview'),null);
  const codes=[{code:'310',hex:'000000'},{code:'B5200',hex:'FFFFFF'},{code:'L3746'}];
  await db.put('projects',{...await db.get('projects',p.id),local_legend:{confirmed:true,codes}});
  await m.go('#/p/'+p.id);
  assert.ok(m.find('[data-go="#/chart/'+p.id+'"]'));
});
