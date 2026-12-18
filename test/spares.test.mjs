import test from 'node:test';
import assert from 'node:assert/strict';
import { compatible, adjust, entry } from '../app/core/spares.js';
import { mount } from './mount.mjs';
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
