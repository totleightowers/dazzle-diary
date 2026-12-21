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

test('compare turns the cover with its frame and keeps shop and missing covers to scale',async()=>{
  const m=await mount();
  await m.sync();
  const p=await m.seed({title:'Stella',cover:'own-stella 1.jpg',width_in:10,height_in:20,status:'received'});
  await m.seed({title:'Unpictured',width_in:10,height_in:10,status:'received'});
  await m.go('#/compare/'+p.id);
  assert.ok(m.find('#page-help').hidden);
  await m.tap('[data-act="pagehelp"]');
  assert.equal(m.find('#page-help').hidden,false);
  assert.equal(m.find('.size-canvas img').src,'/covers/own-stella%201.jpg');
  await m.tap('[data-rotate="0"]');
  assert.equal(m.find('.size-canvas.rotated img').src,'/covers/own-stella%201.jpg');
  const search=m.find('#size-query');
  search.value='Moon Eater';
  await search.oninput();
  await m.tap('[data-compare="0"]');
  const shop=m.all('.size-canvas img')[1];
  assert.equal(shop.src,m.IMAGE+'?width=600');
  shop.onerror();
  assert.equal(m.all('.size-canvas').length,2);
  assert.equal(m.all('.size-canvas img').length,1);
  search.value='Unpictured';
  await search.oninput();
  await m.tap('[data-compare="0"]');
  assert.equal(m.all('.size-canvas').length,3);
  assert.equal(m.all('.size-canvas')[2].querySelector('img'),null);
});

test('a missing local cover falls back to the linked shop picture',async()=>{
  const m=await mount();
  await m.sync();
  const p=await m.seed({title:'Moon Eater',shop:'dac',dac_handle:'moon-eater',cover:'lost.jpg',
    width_in:23.6,height_in:30.7,status:'received'});
  await m.go('#/compare/'+p.id);
  const img=m.find('.size-canvas img');
  await img.onerror();
  assert.equal(img.src,m.IMAGE+'?width=600');
  img.onerror();
  assert.equal(m.find('.size-canvas img'),null);
  assert.ok(m.find('.size-canvas'));
});
