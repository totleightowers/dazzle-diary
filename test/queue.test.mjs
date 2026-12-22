import test from 'node:test';
import assert from 'node:assert/strict';
import {schedule,mergeQueue} from '../app/core/queue.js';
import * as db from '../app/local/idb.js';
import {ALL_STATUSES} from '../app/core/status.js';
import {mount} from './mount.mjs';
test('earliest start, unavailable kits, unknown pace and deadlines',()=>{
  const rows=[{id:1,earliest:'2026-01-05',deadline:'2026-01-08'},{id:2,status:'completed'},{id:3},{id:4}];
  const a=schedule(rows,rows.map(row=>({status:'received',...row})),{1:{hours:5},4:{hours:2}},7,'2026-01-01');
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
    const next=await m.seed({title:'Next',status:'received',progress:0});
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
    assert.ok(await m.until(()=>m.find('#queue-rows')));
    assert.equal(m.all('[data-place]').length,2);
    await m.go(path);
    await m.tap('#queue-membership');
    assert.deepEqual(await m.api('/queue'),[plan]);
    assert.equal(m.find('#queue-membership').textContent,'Add to queue');
    const after=await m.api('/projects/'+next.id);
    assert.equal(after.status,'received');
    assert.equal(after.progress,0);
    assert.equal(after.date_started,next.date_started);
  });
}

test('leaving either waiting status removes just that plan',async()=>{
  const m=await mount();
  const a=await m.seed({title:'First',status:'received'});
  const b=await m.seed({title:'Last',status:'received'});
  const plans=[{id:a.id,earliest:'',deadline:'2027-02-11'},{id:b.id,earliest:'2027-03-01',deadline:''}];
  const changes=ALL_STATUSES.filter(x=>!['received','notReceived'].includes(x)).map(status=>({status}));
  for (const body of [...changes,{sold_price:0},{progress:100}]) {
    const p=await m.seed({title:'Leaving '+JSON.stringify(body),status:'received'});
    const stale=[plans[0],{id:p.id},plans[1]];
    await m.api('/queue',{method:'PUT',body:{items:stale}});
    assert.equal((await m.api('/queue')).length,3);
    await m.api('/projects/'+p.id,{method:'PATCH',body});
    assert.deepEqual(await db.get('meta','queue'),plans);
    await m.go('#/p/'+p.id);
    assert.equal(m.find('#queue-membership'),null);
    await assert.rejects(m.api('/queue/'+p.id,{method:'PUT'}),/Received, not started/);
    assert.deepEqual(await m.api('/queue',{method:'PUT',body:{items:stale}}),plans);
    await m.api('/projects/'+p.id,{method:'PATCH',body:{status:'received',progress:0}});
    assert.deepEqual(await m.api('/queue'),plans);
  }
});

test('queue reads and restores remove legacy sales and gifts, including existing plans',async()=>{
  const m=await mount();
  const a=await m.seed({title:'Keep',status:'received'});
  const b=await m.seed({title:'Gift',status:'received'});
  const sold=await db.put('projects',{title:'Sale',status:'received',sold_price:4});
  const keep={id:a.id,earliest:'',deadline:'2027-01-21'};
  await db.put('meta',[{id:sold},keep,{id:b.id}],'queue');
  assert.deepEqual(await m.api('/queue'),[keep,{id:b.id}]);
  assert.deepEqual(await db.get('meta','queue'),[keep,{id:b.id}]);
  await m.api('/restore',{method:'POST',body:{
    projects:[{id:99,title:'Gift',status:'received',disposition:'gifted'},
              {id:98,title:'Sale',status:'received',sold_price:4},
              {id:97,title:'New kit',status:'received'}],
    queue:[{id:99},{id:98},{id:97,deadline:'2027-02-22'}]
  }});
  const kit=(await m.api('/projects')).find(x=>x.title==='New kit');
  assert.deepEqual(await db.get('meta','queue'),[keep,{id:kit.id,earliest:'',deadline:'2027-02-22'}]);
  await m.go('#/queue');
  assert.equal(m.all('[data-place]').length,2);
  assert.doesNotMatch(m.find('#queue-rows').textContent,/Gift|Sale/);
});

test('starting from the painting page, a first session and a new hold all remove the queued painting',async()=>{
  const m=await mount();
  const a=await m.seed({title:'Queue start',status:'received'});
  const b=await m.seed({title:'Manual time',status:'received'});
  const c=await m.seed({title:'Pause',status:'received'});
  await m.api('/queue',{method:'PUT',body:{items:[a,b,c]}});
  await m.go('#/queue');
  await m.tap('.queue-open');
  assert.equal(location.hash,'#/p/'+a.id);
  assert.equal((await m.api('/projects/'+a.id)).status,'received');
  await m.tap('[data-act="starttimer"]');
  await m.api('/timer',{method:'DELETE'});
  assert.equal((await m.api('/projects/'+a.id)).status,'started');
  assert.deepEqual((await db.get('meta','queue')).map(x=>x.id),[b.id,c.id]);
  await m.api('/projects/'+b.id+'/sessions',{method:'POST',body:{minutes:10,on:'2026-01-01'}});
  assert.deepEqual((await db.get('meta','queue')).map(x=>x.id),[c.id]);
  await m.api('/projects/'+c.id+'/holds',{method:'POST',body:{held:'2026-01-01'}});
  assert.deepEqual(await db.get('meta','queue'),[]);
});

test('the queue picker lists only unstarted kits, including orders still on the way',async()=>{
  const m=await mount();
  for (const status of ALL_STATUSES) await m.seed({title:'Choice '+status,status});
  await m.go('#/queue');
  const options=m.all('#queue-kit option').map(x=>x.textContent).filter(t=>t.startsWith('Choice '));
  assert.deepEqual(options,['Choice notReceived · Not received','Choice received']);
});

test('restoring a plan from before starting or leaving the stash cannot rewind a painting',async()=>{
  const m=await mount();
  const projects=[];
  const local=[];
  for (const status of ['started','onHold','completed','abandoned','gifted','destashed']) {
    const title='Already '+status;
    local.push(await m.seed({title,status}));
    projects.push({id:500+projects.length,title,status:'received'});
  }
  await m.api('/restore',{method:'POST',body:{projects,queue:projects}});
  const queue=await m.api('/queue');
  for (const p of local) {
    assert.equal((await m.api('/projects/'+p.id)).status,p.status);
    assert.ok(!queue.some(x=>x.id===p.id));
  }
});

test('queue shows a shortlist, hides help and preserves old plans when reordered',async()=>{
  const m=await mount({width:320});
  const a=await m.seed({title:'Stella',artist:'Geneva Bowers',cover:'stella.jpg',status:'received'});
  const b=await m.seed({title:'Frost & Flurry',status:'received'});
  const plan={id:a.id,earliest:'2027-01-01',deadline:'2027-03-15'};
  await m.api('/queue',{method:'PUT',body:{items:[plan]}});
  await m.go('#/queue');
  assert.equal(m.find('.queue-open img').getAttribute('src'),'/covers/stella.jpg?thumb=1');
  assert.match(m.find('.queue-open').textContent,/Geneva Bowers/);
  for (const selector of ['#queue-week','#queue-start','[data-plan]','[data-start-kit]']) assert.equal(m.find(selector),null);
  assert.doesNotMatch(m.text(),/Finish date unknown|Earliest start|Finish by/);
  assert.ok(m.find('#page-help').hidden);
  const help=await m.tap('[data-act="pagehelp"]');
  assert.equal(help.getAttribute('aria-expanded'),'true');
  assert.equal(m.find('#page-help').hidden,false);
  await m.tap('[data-act="pagehelp"]');
  assert.ok(m.find('#page-help').hidden);
  const picker=m.find('#queue-kit');
  assert.ok(m.find('#queue-add').disabled);
  picker.value=String(b.id);
  picker.onchange();
  await m.tap('#queue-add');
  assert.ok(await m.until(()=>m.all('[data-place]').length===2));
  await m.tap('[data-step="1"]');
  assert.ok(await m.until(()=>m.find('.queue-open').dataset.go==='#/p/'+b.id));
  await m.tap('[data-step="0"]');
  assert.ok(await m.until(()=>m.all('[data-place]').length===1));
  assert.deepEqual(await m.api('/queue'),[plan]);
  assert.equal((await m.api('/projects/'+b.id)).status,'received');
});

test('queue rows show stash counts and centimetres, mark estimates and omit missing facts',async()=>{
  const m=await mount({width:1225});
  const kit=details=>m.seed({status:'received',...details});
  const a=await kit({title:'Stella',drills:66304,colors:56,width_in:22,height_in:29});
  const b=await kit({title:'Estimated',width_in:10,height_in:10,shape:'Square'});
  const c=await kit({title:'Unknown'});
  await m.api('/queue',{method:'PUT',body:{items:[a,b,c]}});
  await m.go('#/queue');
  const facts=i=>m.all(`[data-place="${i}"] .queue-facts span`).map(el=>el.textContent);
  assert.deepEqual(facts(0),['66,304 drills','56 colours','55.88 × 73.66 cm']);
  assert.deepEqual(facts(1),['≈10,400 drills','25.4 × 25.4 cm']);
  assert.deepEqual(facts(2),[]);
});

test('a kit on order keeps its place through delivery, corrections and stale restores',async()=>{
  const m=await mount({width:320});
  await m.api('/queue',{method:'PUT',body:{items:[]}});
  const p=await m.seed({title:'On the way',status:'notReceived'});
  const next=await m.seed({title:'Next',status:'received'});
  await m.go('#/p/'+p.id);
  await m.tap('#queue-membership');
  assert.equal(m.find('#queue-membership').textContent,'Remove from queue');
  assert.equal(m.find('[data-act="starttimer"]'),null);
  await m.api('/queue/'+next.id,{method:'PUT'});
  await m.go('#/queue');
  assert.match(m.find('.queue-open').textContent,/Not received/);
  const list=await m.api('/queue');
  assert.deepEqual(list.map(x=>x.id),[p.id,next.id]);
  const stale={projects:[{id:999,title:'On the way',status:'notReceived'}],queue:[{id:999}]};
  for (const status of ['received','notReceived','received']) {
    await m.api('/projects/'+p.id,{method:'PATCH',body:{status}});
    assert.deepEqual(await m.api('/queue'),list);
  }
  await m.api('/restore',{method:'POST',body:stale});
  assert.equal((await m.api('/projects/'+p.id)).status,'received');
  assert.deepEqual(await m.api('/queue'),list);
  await m.api('/projects/'+p.id,{method:'PATCH',body:{status:'started'}});
  await m.api('/restore',{method:'POST',body:stale});
  assert.equal((await m.api('/projects/'+p.id)).status,'started');
  assert.deepEqual(await m.api('/queue'),list.slice(1));
});

test('restoring a queued order remaps its project and keeps the status',async()=>{
  const m=await mount();
  await m.api('/queue',{method:'PUT',body:{items:[]}});
  const body={projects:[{id:77,title:'In transit',status:'notReceived'}],queue:[{id:77}]};
  await m.api('/restore',{method:'POST',body});
  const kit=(await m.api('/projects')).find(p=>p.title==='In transit');
  assert.equal(kit.status,'notReceived');
  assert.deepEqual((await m.api('/queue')).map(x=>x.id),[kit.id]);
});

test('queue cards show exactly the eligible challenges, including manual picks and dates',async()=>{
  const m=await mount({width:320});
  const a=await m.seed({title:'Match',artist:'Artist A',status:'notReceived'});
  const b=await m.seed({title:'Hand-picked',artist:'Artist B',status:'received'});
  const c=await m.seed({title:'No match',artist:'Artist C',status:'received'});
  await m.api('/queue',{method:'PUT',body:{items:[a,b,c]}});
  const save=body=>m.api('/challenges',{method:'POST',body});
  const artist=await save({name:'Artist picks',groups:[{conds:[{f:'artist',vals:['Artist A']}]}]});
  const manual=await save({name:'Selected kits',picks:[a.id,b.id],from:'2099-10-01'});
  await save({name:'Old challenge',picks:[a.id],to:'2000-01-01'});
  await m.go('#/queue');
  const badges=i=>m.all(`[data-place="${i}"] .queue-challenges .tag`).map(e=>e.textContent);
  assert.deepEqual(badges(0),['Artist picks','Selected kits · From 01 Oct 2099','Old challenge · Ended']);
  assert.deepEqual(badges(1),['Selected kits · From 01 Oct 2099']);
  assert.equal(m.find('[data-place="2"] .queue-challenges'),null);
  await m.api('/challenges/'+manual.id,{method:'DELETE'});
  await m.api('/challenges/'+artist.id,{method:'PATCH',body:{name:'Updated',picks:[b.id]}});
  await m.go('#/queue');
  assert.deepEqual(badges(0),['Old challenge · Ended']);
  assert.deepEqual(badges(1),['Updated']);
});
