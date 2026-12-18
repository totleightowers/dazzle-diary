import test from 'node:test';
import assert from 'node:assert/strict';
import {recap} from '../app/core/recap.js';
const t={done:2,placed:12345678,hours:5,days:2,spendBy:[{currency:'GBP',total:123}]};
const projects=['A','B'].map(artist=>({artist,status:'completed',date_completed:'2026-01-01',
  title:'Private'.repeat(20),cover:'private.jpg',notes:'Secret',location:'Box'}));
test('recap defaults to totals and optional fields respect the period',()=>{
  const base=recap(t,'2026-01',projects,{},'2026-01-20');
  assert.equal(base.pictures.length,0);
  assert.doesNotMatch(base.lines.join(' '),/Secret|Private|Box|GBP/);
  assert.match(base.lines.join(' '),/partial period.*12,345,678/);
  const full=recap(t,'2026',projects,{pictures:true,titles:true,favourites:true,spend:true},'2027-01-01');
  assert.match(full.lines.join(' '),/Tie between 2.*Unknown.*GBP.*Private/);
  assert.equal(full.pictures.length,2);
  assert.ok(full.lines.every(s=>s.length<=60));
  assert.equal(recap({...t,done:0},'2025',projects,{pictures:true},'2026-01-01').pictures.length,0);
});
