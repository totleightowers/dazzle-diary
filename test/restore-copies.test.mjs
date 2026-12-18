import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './mount.mjs';
import {planRestore,missingSessions} from '../app/core/restore.js';

test('legacy and portable backups preserve copies, plans and identical sessions on repeat',async()=>{
  const m=await mount();
  for(const portable of [false,true]){
    const title=portable?'New twins':'Older twins';
    const projects=['Round','Square'].map((shape,i)=>({title,shape,id:20+i,notes:shape,status:'received',
      ...(portable?{backup_id:'painting'+i}:{})}));
    const sessions=[0,1].map(i=>({project_id:20,on:'2026-01-01',minutes:30,note:'same',
      ...(portable?{backup_id:'session'+i}:{})}));
    const restore=()=>m.api('/restore',{method:'POST',body:{projects,sessions,queue:[{id:20},{id:21}]}});
    const r=await restore();
    assert.equal(r.added,2);
    assert.equal(r.sessions,2);
    const rows=(await m.api('/projects')).filter(x=>x.title===title);
    const round=rows.find(r=>r.shape==='Round');
    assert.equal(round.notes,'Round');
    assert.equal(round.hours,1);
    assert.equal(rows.find(r=>r.shape==='Square').notes,'Square');
    assert.equal((await m.api('/queue')).filter(x=>rows.some(p=>p.id===x.id)).length,2);
    await m.api('/projects/'+round.id,{method:'PATCH',body:{title:'My '+title}});
    const rerun=await restore();
    assert.equal(rerun.added,0);
    assert.equal(rerun.sessions,0);
    assert.equal((await m.api('/projects/'+round.id)).title,'My '+title);
  }
});
test('a backup assigns stable ids to older records, including separate same-day sessions',async()=>{
  const m=await mount();
  const p=await m.seed({title:'Dawn',status:'started'});
  for(const note of ['AM','PM'])await m.api('/projects/'+p.id+'/sessions',{method:'POST',body:{minutes:30,note}});
  const ids=async()=>{
    await m.api('/backup/ids',{method:'POST'});
    const x=await m.api('/projects/'+p.id);
    return [x.backup_id,...x.sessions.map(e=>e.backup_id)];
  };
  const a=await ids();
  assert.equal(new Set(a).size,3);
  assert.ok(a.every(Boolean));
  assert.deepEqual(await ids(),a);
});
test('legacy ambiguous copies stay separate and sessions match notes and multiplicity',()=>{
  const p={title:'Same'};
  const plan=planRestore([{...p,id:1},{...p,id:2}],[{...p,id:5}]);
  assert.equal(plan.get(5).ambiguous,true);
  const am={on:'2026-01-01',minutes:20,note:'AM'};
  const pm={...am,note:'PM'};
  assert.deepEqual(missingSessions([am],[am,am,pm]),[am,pm]);
});
