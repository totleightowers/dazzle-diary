import test from 'node:test';
import assert from 'node:assert/strict';
import {transition,stop,elapsed} from '../app/core/timer.js';
import {mount} from './mount.mjs';
import * as db from '../app/local/idb.js';

test('legacy active time, pause across restart, reversed clocks and review',()=>{
  const old={started_at:new Date(0).toISOString()};
  const paused=transition(old,'pause',60000);
  assert.equal(stop(JSON.parse(JSON.stringify(paused)),{},1000000).minutes,1);
  assert.equal(stop(transition(paused,'resume',1000000),{},1120000).minutes,3);
  assert.equal(stop(old,{},12*3600000).review,true);
  assert.equal(stop(old,{},-10).skew,true);
  assert.equal(elapsed({started_at:'oops'}).ms,0);
});
test('review saves only once, then minutes can be corrected',async()=>{
  const m=await mount({width:360});
  const p=await m.seed({title:'Review',status:'received'});
  await db.put('meta',{project_id:p.id,started_at:new Date(Date.now()-13*3600000).toISOString()},'timer');
  const post=(path,body)=>m.api(path,{method:'POST',body});
  await assert.rejects(post('/timer',{project_id:p.id}));
  assert.equal((await post('/timer/stop')).review,true);
  await m.go('#/p/'+p.id);
  await m.tap('[data-act="stoptimer"]');
  assert.equal(m.find('#timer-review').hidden,false);
  const saved=await post('/timer/stop',{confirmed:true,minutes:120});
  assert.equal((await post('/timer/stop')).alreadyStopped,true);
  await m.api('/sessions/'+saved.id,{method:'PATCH',body:{minutes:30}});
  const r=await m.api('/projects/'+p.id);
  assert.equal(r.sessions.length,1);
  assert.equal(r.hours,0.5);
  assert.equal(r.status,'started');
});
