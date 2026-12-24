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

test('one session row allows minute correction without a second list',async()=>{
  const m=await mount({width:320});
  const p=await m.seed({title:'Evening',status:'started'});
  await m.api('/projects/'+p.id+'/sessions',{method:'POST',body:{minutes:45,note:'Blue sky',on:'2026-11-22'}});
  await m.go('#/p/'+p.id);
  assert.doesNotMatch(m.text(),/Edit logged minutes/);
  assert.equal(m.all('.session-time').length,1);
  m.find('.session-time input').value='30';
  await m.tap('.session-time [data-act="editminutes"]');
  const row=await m.api('/projects/'+p.id);
  assert.equal(row.hours,0.5);
  assert.equal(row.sessions.length,1);
  assert.equal(row.sessions[0].note,'Blue sky');
});

// Stand in for the phone's private clock. A second tap can arrive while the
// page is saving the previous one, and may supersede its acknowledgement.
function notification() {
  let next = 0;
  return {
    clock:null,
    split(changes) {
      this.clock = {...this.clock,...changes,revision:String(++next)};
    },
    sync(snapshot,ack) {
      const incoming = JSON.parse(snapshot);
      if (incoming && this.clock?.revision && this.clock.session===incoming.session &&
          this.clock.revision!==ack) return JSON.stringify(this.clock);
      this.clock = incoming;
      return null;
    }
  };
}

test('session controls stay in sync in both directions and the notification opens the project',async()=>{
  const phone=notification();
  const m=await mount({syncTimer:phone.sync.bind(phone)});
  const p=await m.seed({title:'Out and back',status:'received'});
  await m.go('#/p/'+p.id);
  await m.tap('[data-act="starttimer"]');
  assert.equal(phone.clock.project,p.id);
  assert.equal(phone.clock.title,p.title);
  assert.equal(phone.clock.paused,false);
  phone.split({paused:true,ms:180000});
  await m.window.__timerChanged();
  assert.equal(m.find('[data-act="pausetimer"]').textContent,'Resume');
  assert.equal((await m.api('/timer')).active_ms,180000);
  await m.tap('[data-act="pausetimer"]');
  assert.equal(phone.clock.paused,false);
  assert.equal(phone.clock.ms,180000);
  await m.tap('[data-act="pausetimer"]');
  assert.equal(phone.clock.paused,true);
  await m.go('#/');
  phone.split({paused:false,since:Date.now()});
  await m.window.__timerChanged();
  assert.match(m.text(),/Timing · Out and back/);
  await m.window.__timerChanged(p.id);
  await m.settle();
  assert.equal(location.hash,'#/p/'+p.id);
  await m.tap('[data-act="discardtimer"]');
  assert.equal(phone.clock,null);
  assert.equal((await m.api('/projects/'+p.id)).sessions.length,0);
});

test('End while closed uses the tap date and cumulative active time, exactly once',async()=>{
  const phone=notification();
  const syncTimer=phone.sync.bind(phone);
  const m=await mount({syncTimer});
  const p=await m.seed({title:'Before midnight',status:'started'});
  await m.api('/timer',{method:'POST',body:{project_id:p.id}});
  const ended=Date.parse('2026-09-12T23:59:59Z');
  phone.split({paused:true,ms:30*60000,ended});
  const reopened=await mount({syncTimer});
  await Promise.all([reopened.window.__timerChanged(),reopened.api('/timer/stop',{method:'POST'})]);
  assert.equal(phone.clock,null);
  const row=await reopened.api('/projects/'+p.id);
  assert.equal(row.hours,0.5);
  assert.equal(row.sessions.length,1);
  assert.equal(row.sessions[0].on,'2026-09-12');
  assert.equal(row.sessions[0].minutes,30);
  assert.equal(await reopened.api('/timer'),null);
});

test('End during a pause acknowledgement preserves review, the stop date and corrected minutes',async()=>{
  const phone=notification();
  const ended=Date.parse('2026-09-12T23:59:59Z');
  const m=await mount({syncTimer(snapshot,ack){
    if (ack==='1') phone.split({ended,review:true});
    return phone.sync(snapshot,ack);
  }});
  const prefs=new Map();
  globalThis.localStorage={getItem:key=>prefs.get(key),setItem:(key,value)=>prefs.set(key,value)};
  const p=await m.seed({title:'Long evening',status:'started'});
  await m.go('#/p/'+p.id);
  await m.tap('[data-act="starttimer"]');
  const hours=m.find('#review-hours');
  hours.value='2';
  hours.oninput();
  assert.ok(await m.until(()=>phone.clock.limit===7200000));
  phone.split({paused:true,ms:7200000});
  await m.window.__timerChanged();
  assert.equal(m.find('#timer-review').hidden,false);
  assert.equal(Number(m.find('#review-minutes').value),120);
  assert.equal(phone.clock.review,true);
  assert.equal((await m.api('/projects/'+p.id)).sessions.length,0);
  await m.go('#/');
  await m.go('#/p/'+p.id);
  assert.equal(m.find('#timer-review').hidden,false);
  m.find('#review-minutes').value='90';
  await m.tap('[data-act="confirmtimer"]');
  assert.equal(phone.clock,null);
  const row=await m.api('/projects/'+p.id);
  assert.equal(row.sessions[0].on,'2026-09-12');
  assert.equal(row.hours,1.5);
});

test('a stale notification cannot affect a replacement session and project deletion clears the clock',async()=>{
  const phone=notification();
  const m=await mount({syncTimer:phone.sync.bind(phone)});
  const p=await m.seed({title:'Again',status:'started'});
  const start=()=>m.api('/timer',{method:'POST',body:{project_id:p.id}});
  await start();
  const previous=phone.clock;
  await m.api('/timer',{method:'DELETE'});
  const current=await start();
  phone.clock=previous;
  phone.split({paused:true,ended:Date.now()});
  assert.equal((await m.api('/timer')).session,current.session);
  assert.equal(phone.clock.paused,false);
  assert.equal(phone.clock.session,current.session);
  await m.api('/projects/'+p.id,{method:'DELETE'});
  assert.equal(phone.clock,null);
});
