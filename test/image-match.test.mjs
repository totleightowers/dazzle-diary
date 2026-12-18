import test from 'node:test';
import assert from 'node:assert/strict';
import {fingerprint, distance, rankPictures} from '../app/core/image-match.js';
import {mount} from './mount.mjs';

test('synthetic contrast and brightness shifts rank ahead of unrelated pictures',()=>{
  const pattern = shift => fingerprint(Uint8Array.from({length:288},(_,i)=>30+shift+Math.floor(i/4)*37%150));
  const query = pattern(0);
  const inverse = [...query].map(x=>x==='0'?1:0).join('');
  assert.equal(distance(query,inverse),64);
  assert.deepEqual(rankPictures(query,[{project:1,prints:[inverse]},{project:2,prints:[pattern(20)]}]),
    [{project:2,distance:0}]);
  assert.throws(()=>fingerprint([]));
  assert.throws(()=>distance('x',query));
});
test('offline picker available without a catalogue',async()=>{
  const m=await mount({width:360});
  await m.go('#/browse');
  await m.tap('[data-go="#/picture"]');
  assert.ok(m.find('#picture-file'));
});
