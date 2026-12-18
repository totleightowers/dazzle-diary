import test from 'node:test';
import assert from 'node:assert/strict';
import { pace, paceSamples, finishDate } from '../app/core/pace.js';
import { mount } from './mount.mjs';

const p = {id:1,shape:'Square',status:'completed',drills:1000,drills_estimated:1};
const q = {id:2,shape:'Square',progress:25,drills:2000};
const days = [1,2,3,4].map(n=>({project_id:1,on:'2026-01-0'+n}));
const history = days.map(d=>({...d,from:10,to:20,drills:1000}));
const sessions = days.map((d,i)=>({...d,minutes:[30,30,60,900][i]}));
test('weighted daily evidence excludes unrelated time and corrections',()=>{
  const samples = paceSamples([p,q],[...sessions,{...days[0],minutes:0}],
    [...history,{...history[0],to:5},{...history[0],drills:0}]);
  const result = pace(q,samples);
  assert.equal(result.hours,10);
  assert.equal(result.days,3);
  assert.equal(result.rate,150);
  assert.equal(result.sampleEstimated,true);
  assert.equal(pace({...q,id:1},samples).source,'This project');
  assert.ok(pace({...q,shape:'Round'},samples).reason);
  assert.ok(pace(q,samples,121).reason);
  assert.ok(pace(q,samples.slice(1)).reason);
  assert.ok(pace({},samples).reason);
  assert.equal(pace(p,[]).hours,0);
  assert.equal(finishDate('2026-01-01',10,5),'2026-01-15');
  assert.equal(finishDate('2026-01-01',10,0),null);
});
test('project displays why a finish date is unavailable',async()=>{
  const m=await mount({width:360});
  const r=await m.seed({...q,title:'Untimed',status:'started'});
  await m.go('#/p/'+r.id);
  assert.match(m.text(),/1,500 drills left/);
  assert.match(m.text(),/3 days/);
});
