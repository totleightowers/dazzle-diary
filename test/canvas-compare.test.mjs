import test from 'node:test';
import assert from 'node:assert/strict';
import {dimensions,compare} from '../app/core/canvas-compare.js';
import {mount} from './mount.mjs';
test('common scale, area and rotation',()=>{
  const p={width_in:10,height_in:20,shape:'Round'};
  const result=compare([{project:{}},{project:p},{project:{...p,width_in:20},rotated:true}]);
  assert.equal(result[0],null);
  assert.equal(result[1].side,result[2].side);
  assert.equal(result[1].ratio,1);
  assert.equal(result[2].ratio,2);
  assert.equal(result[1].estimated,true);
  assert.equal(dimensions(p,true).height,25.4);
  assert.equal(dimensions({...p,width_in:Infinity}),null);
});
for(const width of [360,1028]) test('comparison is transient at '+width,async()=>{
  const m=await mount({width});
  const p=await m.seed({title:'Long',width_in:1,height_in:100,status:'wishlist'});
  await m.go('#/compare/'+p.id);
  await m.tap('[data-rotate="0"]');
  assert.match(m.text(),/rotated/);
  assert.equal((await m.api('/projects/'+p.id)).width_in,1);
});
test('comparison excludes the selected painting and keeps other shapes available',async()=>{
  const m=await mount();
  const a=await m.seed({title:'Winter',shape:'Square',status:'received'});
  await m.seed({title:'Winter',shape:'Round',status:'received'});
  await m.go('#/compare/'+a.id);
  const choices=m.find('#size-options').textContent;
  assert.match(choices,/Winter · Round/);
  assert.doesNotMatch(choices,/Winter · Square/);
});
