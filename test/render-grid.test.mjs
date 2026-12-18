import test from 'node:test';
import assert from 'node:assert/strict';
import {makeGrid} from '../app/core/progress-grid.js';
import {renderPictures,profile,detectGrid,drillColours,confettiMap} from '../app/core/render-grid.js';

test('a saved original works even if imported without a fidelity flag',()=>{
  const covers=JSON.stringify(['x-full3.webp','x-full3.webp','gone-full3.png','own-more-full3.jpg',
    '../bad-full3.jpg','https://example.org/thumb-full3.jpg','thumb.jpg','x-full1.jpg']);
  assert.deepEqual(renderPictures({covers},path=>!path.includes('gone')),['x-full3.webp']);
  assert.deepEqual(renderPictures({covers:JSON.parse(covers)},path=>!path.includes('gone')),['x-full3.webp']);
  assert.deepEqual(renderPictures({covers:'bad',cover:'one-full3.jpg'},()=>true),['one-full3.jpg']);
});

// Synthetic edges at the pixel nearest each drill boundary. These use the
// dimensions of full-size shop renders without storing the artwork.
function edges(length,count) {
  const line=new Float64Array(length);
  for (let n=1;n<count;n++) line[Math.round(n*length/count)]=200;
  return line;
}
test('resized renders keep their grid across the whole picture',()=>{
  for (const [w,h,cols,rows] of [
    [6191,3000,421,204], // Sneaky Cat
    [3000,4159,132,183], // Starry Night
    [3000,4011,261,349], // Autumn Sunset
    [3000,3000,113,113], // Rainbow Rose
    [4320,4320,240,240]  // Year of the Dragon
  ]) {
    const detected=detectGrid(edges(w,cols),edges(h,rows));
    assert.deepEqual([detected?.cols,detected?.rows],[cols,rows]);
  }
});
test('full-size images still require strong, consistent spacing on both axes',()=>{
  const x=edges(6191,421);
  assert.equal(detectGrid(x,edges(3000,201)),undefined);
  assert.equal(detectGrid(x,new Float64Array(3000)),undefined);
  const jpeg=Float64Array.from({length:3000},(_,i)=>i%8===0 ? 160 : 100);
  assert.equal(detectGrid(jpeg,jpeg),undefined);
  const large=edges(5000,1000);
  assert.equal(detectGrid(large,large),undefined);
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

test('distinct saved shades count even below the visual threshold',()=>{
  const samples=image(2,2,(x,y)=>100+20*((x+y)%2));
  const palette=[{hex:'#640000'},{hex:'780000'},{hex:'#780000',finish:'AB'}];
  const grid=makeGrid(2,2,2,2);
  const visual=confettiMap(samples,2,2,grid);
  const matched=confettiMap(samples,2,2,grid,palette);
  assert.equal(visual.changes,0);
  assert.equal(matched.paletteSize,2);
  assert.deepEqual(matched.sections,[{pairs:4,changes:4}]);
  assert.deepEqual([matched.pairs,matched.changes],[4,4]);
  assert.deepEqual(confettiMap(samples,2,2,grid,[...palette].reverse()),matched);
});

test('small shifts across a palette boundary do not create false confetti',()=>{
  const browns=[{hex:'#624b45'},{hex:'#653919'}];
  // A single render colour can straddle both matches under a highlight.
  const samples=new Uint8ClampedArray([96,63,46,255,104,71,54,255]);
  assert.equal(confettiMap(samples,2,1,null,browns).changes,0);
  const shades=[{hex:'#000000'},{hex:'#140000'}];
  for (const [low,high,expected] of [[9,11,0],[5,15,1],[0,20,1]]) {
    const pair=image(2,1,x=>x?high:low);
    assert.equal(confettiMap(pair,2,1,null,shades).changes,expected);
    assert.equal(confettiMap(pair,2,1,null,shades.slice().reverse()).changes,expected);
  }
});

test('palette matching uses the nearest shade once per drill and respects exclusions',()=>{
  const samples=new Uint8ClampedArray([
    0,0,0,255, 32,32,32,255, 0,0,230,255, 0,255,0,255, 0,0,0,0
  ]);
  const palette=[{hex:'#000000'},{hex:'#0000ff'},{hex:'#00FF00'}];
  const grid=makeGrid(5,1,2,1);
  const result=confettiMap(samples,5,1,grid,palette);
  assert.deepEqual([result.pairs,result.changes],[3,2]);
  assert.deepEqual(result.sections,[{pairs:1,changes:0},{pairs:1,changes:1},{pairs:0,changes:0}]);
  grid.cells[1]=null;
  const masked=confettiMap(samples,5,1,grid,palette);
  assert.deepEqual([masked.pairs,masked.changes],[1,0]);
  assert.equal(confettiMap(samples,5,1,grid).changes,1);
});

test('missing, incomplete and indistinguishable palettes preserve the visual map',()=>{
  const samples=image(4,2,x=>[0,27,55,90][x]);
  const original=confettiMap(samples,4,2);
  const black={hex:'#000000'}, white={hex:'#FFFFFF'};
  assert.equal(original.paletteSize,0);
  assert.equal(original.changes,4);
  for (const palette of [null,[],47,[black],[white,{hex:'ffffff'}],[{code:'310'},{code:'B5200'}],
    [black,white,null],[black,white,{hex:'#abcxyz'}],[black,white,{hex:null}]]) {
    assert.deepEqual(confettiMap(samples,4,2,null,palette),original);
  }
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
