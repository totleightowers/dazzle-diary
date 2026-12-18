import test from 'node:test';
import assert from 'node:assert/strict';
import {makeGrid} from '../app/core/progress-grid.js';
import {renderPictures,profile,detectGrid,drillColours,confettiMap} from '../app/core/render-grid.js';

test('a saved original works even if imported without a fidelity flag',()=>{
  const covers=JSON.stringify(['x-full3.webp','x-full3.webp','gone-full3.png','own-more-full3.jpg',
    '../bad-full3.jpg','https://example.org/thumb-full3.jpg','thumb.jpg','x-full1.jpg']);
  assert.deepEqual(renderPictures({covers},path=>!path.includes('gone')),['x-full3.webp']);
  assert.deepEqual(renderPictures({covers:'bad',cover:'one-full3.jpg'},()=>true),['one-full3.jpg']);
});

function image(w,h,colour) {
  const bytes=new Uint8ClampedArray(4*w*h);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    bytes.set([colour(x,y),0,0,255],4*(y*w+x));
  }
  return bytes;
}
function grid(w,h,colour) {
  const rgba=image(w,h,colour);
  return detectGrid(profile(rgba,w,h,false),profile(rgba,w,h,true));
}
test('the fundamental spacing must repeat across both axes',()=>{
  const tiles=(x,y)=>(Math.floor(x/9)+Math.floor(y/9))%2*255;
  const size=grid(216,180,tiles);
  assert.deepEqual([size.cols,size.rows,size.step],[24,20,9]);
  assert.equal(grid(216,180,()=>30),undefined);
  assert.equal(grid(216,180,(x,y)=>x),undefined);
  assert.equal(grid(216,180,x=>tiles(x,0)),undefined);
  assert.equal(grid(215,180,tiles),undefined);
  assert.equal(grid(216,180,(x,y)=>tiles(3*x,3*y)),undefined);
});

test('one sample per drill averages facets and ignores small colour differences',()=>{
  const sample=image(6,3,(x,y)=>x%3===1 && y===1?225:0);
  const averaged=drillColours(sample,2,1);
  assert.deepEqual([...averaged],[25,0,0,255,25,0,0,255]);
  assert.equal(confettiMap(image(2,2,(x,y)=>20*(x+y)),2,2).changes,0);
  sample[3]=0;
  assert.equal(confettiMap(drillColours(sample,2,1),2,1).pairs,0);
});
test('whole and partial sections exclude blanks and never join row ends',()=>{
  const g=makeGrid(3,2,2,2);
  const bytes=image(3,2,(x,y)=>255*((x+y)%2));
  const map=confettiMap(bytes,3,2,g);
  assert.deepEqual(map.widths,[2,1]);
  assert.deepEqual([map.changes,map.pairs],[7,7]);
  assert.deepEqual(map.sections,[{changes:4,pairs:4},{changes:1,pairs:1}]);
  g.cells[1]=null;
  const masked=confettiMap(bytes,3,2,g);
  assert.deepEqual([masked.changes,masked.pairs],[4,4]);
  assert.equal(masked.sections[1].pairs,0);
  assert.deepEqual(g.cells,[0,null]);
});
