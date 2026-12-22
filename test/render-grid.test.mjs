import test from 'node:test';
import assert from 'node:assert/strict';
import {makeGrid} from '../app/core/progress-grid.js';
import {kitPalette,renderPictures,profile,detectGrid,drillColours,confettiMap,previewCuts,placementStats} from '../app/core/render-grid.js';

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

test('a count or fewer than two distinct swatches cannot enable preview',()=>{
  const black={hex:'#000000'}, white={hex:'#FFFFFF'};
  for (const palette of [null,[],47,[black],[white,{hex:'ffffff'}],[{code:'310'},{code:'B5200'}]]) {
    assert.equal(kitPalette(palette),null);
  }
  for (const missing of [null,{hex:'#abcxyz'},{hex:null}]) {
    assert.deepEqual(kitPalette([black,white,missing]),[0,0xffffff]);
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

function sampleWork(w,h,colour,grid=makeGrid(w,h,w,h),palette) {
  return confettiMap(image(w,h,colour),w,h,grid,palette).work;
}

test('confetti, blocking and the two placement directions measure different things',()=>{
  const stats=(w,h,f)=>placementStats(sampleWork(w,h,f,undefined,[{hex:'000000'},{hex:'ff0000'}]).total);
  assert.deepEqual(stats(3,3,()=>0),{drills:9,colours:1,confetti:0,blocking:9,horizontal:9,vertical:9});
  assert.deepEqual(stats(4,4,(x,y)=>255*((x+y)%2)),{drills:16,colours:2,confetti:16,blocking:0,horizontal:0,vertical:0});
  assert.deepEqual(stats(10,2,(_,y)=>255*y),{drills:20,colours:2,confetti:0,blocking:0,horizontal:18,vertical:0});
  assert.deepEqual(stats(2,10,x=>255*x),{drills:20,colours:2,confetti:0,blocking:0,horizontal:0,vertical:18});
  assert.deepEqual(stats(7,1,x=>x<3?0:255),{drills:7,colours:2,confetti:3,blocking:0,horizontal:6,vertical:0});
  assert.equal(stats(4,2,()=>0).blocking,0);
  assert.equal(sampleWork(10,1,x=>10*x).total.confetti,10);
});

test('only whole loads fit and the same runs work for different head sizes',()=>{
  const {total}=sampleWork(7,1,()=>0);
  assert.deepEqual([2,3,4,7,8].map(size=>placementStats(total,size).horizontal),[6,6,4,7,0]);
  assert.throws(()=>placementStats(total,1));
  assert.throws(()=>placementStats(total,2.5));
});

test('seams split groups, transparent drills break runs, excluded sections contribute nothing',()=>{
  const g=makeGrid(12,1,4,1);
  g.cells[1]=null;
  const data=image(12,1,()=>30);
  data[4*9+3]=0;
  const palette=[{hex:'000000'},{hex:'ff0000'}];
  const {total,sections}=confettiMap(data,12,1,g,palette).work;
  assert.deepEqual(placementStats(total),{drills:7,colours:1,confetti:3,blocking:0,horizontal:3,vertical:0});
  assert.deepEqual(sections.map(s=>s.drills),[4,0,3]);
  const split=sampleWork(6,1,()=>0,makeGrid(6,1,2,1),palette);
  assert.deepEqual(placementStats(split.total),{drills:6,colours:1,confetti:6,blocking:0,horizontal:0,vertical:0});
});

test('all measures use the same palette rules as neighbouring drills',()=>{
  const contrast=(x,y)=>100+20*((x+y)%2);
  const g=makeGrid(3,3,3,3);
  const shades=[{hex:'640000'},{hex:'780000'}];
  const work=palette=>placementStats(sampleWork(3,3,contrast,g,palette).total);
  assert.equal(work(shades).confetti,9);
  assert.equal(work(shades).horizontal,0);
  assert.equal(work().blocking,9);
  assert.deepEqual(work([...shades,{}]),work(shades));
});

test('preview uses saved sections, then 10 cm cuts with partial edges, then equal tiles',()=>{
  const project=Object.freeze({width_in:33,height_in:22});
  const cuts=previewCuts(project);
  assert.deepEqual(cuts,makeGrid(83.82,55.88,10,10));
  const {sections,total}=sampleWork(336,224,()=>0,cuts);
  assert.equal(total.drills,336*224);
  assert.deepEqual([3,4,5].map(y=>sections[y*9+5].drills),[1640,1640,984]);
  cuts.cells[0]=null;
  assert.equal(previewCuts({grid:cuts}),cuts);
  assert.equal(previewCuts({width_in:2}),null);
  assert.equal(previewCuts({width_in:900,height_in:900}),null);
  assert.equal(sampleWork(16,16,()=>0,previewCuts({})).sections.length,64);
});

test('colour counts use distinct matched shades in each cut and across the visible kit',()=>{
  const palette=['000000','140000','ff0000','00ff00','140000'].map(hex=>({hex}));
  const grid=makeGrid(8,1,3,1);
  const samples=image(8,1,x=>[0,20,0,20,255,20,255,0][x]);
  const {total,sections}=confettiMap(samples,8,1,grid,palette).work;
  assert.equal(total.colours,3); // The shared red counts once and the unused green never counts.
  assert.deepEqual(sections.map(s=>s.colours),[2,2,2]);
  assert.equal(placementStats(total,2).colours,3);
  assert.equal(placementStats(total,15).colours,3);
  grid.cells[1]=null;
  samples[6*4+3]=0;
  const masked=confettiMap(samples,8,1,grid,palette).work;
  assert.equal(masked.total.colours,2);
  assert.deepEqual(masked.sections.map(s=>s.colours),[2,0,1]);
});

test('no picture-only colour count is guessed when a palette is unavailable',()=>{
  const grid=makeGrid(8,1,4,1);
  const samples=image(8,1,x=>[0,16,27,28,28,0,255,0][x]);
  for (const list of [[],[{hex:'000000'},{}]]) {
    const {matched,sections}=confettiMap(samples,8,1,grid,list,{colors:77}).work;
    assert.equal(matched,0);
    assert.deepEqual(sections.map(s=>s.colours),[0,0]);
  }
});

test('the whole kit keeps its listed count even if the picture shows fewer shades',()=>{
  const pixels=image(4,1,()=>0);
  const grid=makeGrid(4,1,2,1);
  grid.cells[1]=null;
  const list=[{code:'310',hex:'000000'},{code:'AB310',hex:'000000'},{code:'White',hex:'ffffff'}];
  const map=confettiMap(pixels,4,1,grid,list);
  assert.equal(map.work.total.colours,3);
  assert.equal(map.work.matched,1);
  assert.equal(map.paletteSize,2);
  assert.equal(map.missingSwatches,0);
  assert.deepEqual(map.work.sections.map(s=>s.colours),[1,0]);
  assert.equal(confettiMap(pixels,4,1,grid,undefined,{colors:77}).work.total.colours,77);
  assert.equal(confettiMap(pixels,4,1,grid,list,{colors:4}).work.total.colours,4);
  assert.equal(confettiMap(pixels,4,1,grid,list,{colors:4,local_legend:{confirmed:true}}).work.total.colours,3);
});

test('an unavailable swatch preserves the kit count and known swatches help identify close colours in cuts',()=>{
  const list=[{code:'310',hex:'000000'},{code:'321',hex:'140000'},{code:'L3746',hex:null,count:299}];
  const grid=makeGrid(6,1,3,1);
  const pixels=image(6,1,x=>[0,20,0,255,255,250][x]);
  const result=confettiMap(pixels,6,1,grid,list);
  assert.equal(result.work.total.colours,3);
  assert.equal(result.paletteSize,2);
  assert.equal(result.work.matched,2);
  assert.equal(result.missingSwatches,1);
  assert.deepEqual(result.work.sections.map(s=>s.colours),[2,1]);
  assert.equal(result.changes,confettiMap(pixels,6,1,grid,list.slice(0,2)).changes);
});

test('recorded quantities recover isolated drills when a render shifts the background towards their swatch',()=>{
  const grid=makeGrid(10,10,10,10);
  const spots=new Set([44,55,77]);
  const picture=image(10,10,(x,y)=>spots.has(10*y+x)?69:33);
  const codes=[{code:'A',hex:'000000',count:97},{code:'B',hex:'3c0000',count:3}];
  const run=list=>confettiMap(picture,10,10,grid,list);
  const fitted=run(codes);
  assert.equal(fitted.fitted,true);
  assert.equal(fitted.work.total.confetti,3);
  assert.equal(fitted.work.total.blocking,97);
  assert.equal(fitted.changes,12);
  assert.deepEqual(run(codes.slice().reverse()),fitted);
  for (const count of [null,undefined,20,70,-1]) {
    const map=run([{...codes[0],count},codes[1]]);
    assert.equal(map.fitted,false);
    assert.equal(map.work.total.confetti,0);
  }
  picture[3]=0;
  assert.equal(run(codes).fitted,false);
});

test('quantity adjustment keeps exact shades and does not create drills to fill a quota',()=>{
  const grid=makeGrid(10,10,5,10);
  const codes=[{code:'A',hex:'000000',count:50},{code:'B',hex:'3c0000',count:50}];
  const picture=image(10,10,(x,y)=>x===0&&y===0?60:0);
  const map=confettiMap(picture,10,10,grid,codes);
  assert.equal(map.fitted,false);
  assert.equal(map.work.total.confetti,1);
  assert.equal(map.work.total.blocking,99);
  assert.equal(map.work.matched,2);
  const flat=confettiMap(image(10,10,()=>33),10,10,grid,codes);
  assert.equal(flat.work.matched,1);
  assert.equal(flat.work.total.confetti,0);
});

test('a regular stripe pattern does not alias with the quantity sample',()=>{
  const codes=[{code:'A',hex:'000000',count:4096},{code:'B',hex:'ffffff',count:4096}];
  const map=confettiMap(image(128,64,x=>x%2?235:15),128,64,makeGrid(128,64,128,64),codes);
  assert.equal(map.fitted,false);
  assert.equal(map.work.total.confetti,0);
  assert.equal(placementStats(map.work.total,4).vertical,8192);
});

test('a sparkle near a swatch boundary is not another shade or a patch of confetti',()=>{
  const grid=makeGrid(7,7,7,7);
  const palette=[{code:'A',hex:'646464'},{code:'B',hex:'707070'}];
  const samples=image(7,7,(x,y)=>x===3 && y===3?108:101);
  for (let i=0;i<samples.length;i+=4) samples[i+1]=samples[i+2]=samples[i];
  const original=samples.slice();
  const result=confettiMap(samples,7,7,grid,palette);
  assert.deepEqual(samples,original);
  assert.equal(result.work.total.confetti,0);
  assert.equal(result.work.total.blocking,49);
  assert.equal(result.work.sections[0].colours,1);
  assert.equal(result.work.total.colours,2);
});

test('a continuous patch votes for one shade even where two samples cannot be averaged',()=>{
  const palette=[{hex:'000000'},{hex:'140000'}];
  const map=confettiMap(image(2,1,x=>x?11:9),2,1,makeGrid(2,1,2,1),palette);
  assert.equal(map.changes,0);
  assert.equal(map.work.sections[0].colours,1);
  assert.equal(map.work.matched,2);
});

test('isolated drills, pairs and triples keep their own shades even in a cut full of one colour',()=>{
  const grid=makeGrid(10,10,10,10);
  const marks=new Map([[11,8],[33,16],[34,16],[65,100],[66,100],[67,100]]);
  const palette=['000000','090000','100000','640000'].map(hex=>({hex}));
  const data=image(10,10,(x,y)=>marks.get(10*y+x)||0);
  for (const list of [palette,palette.slice().reverse()]) {
    const {work}=confettiMap(data,10,10,grid,list);
    assert.equal(work.total.confetti,6);
    assert.equal(work.total.blocking,94);
    assert.equal(work.sections[0].colours,4);
  }
});

test('glare filtering cannot borrow drills across a cut, excluded area or transparent gap',()=>{
  const palette=[{hex:'000000'},{hex:'140000'}];
  const grid=makeGrid(4,3,2,3);
  const data=image(4,3,(x,y)=>x<2?7:12);
  for (let i=0;i<12;i++) if (i%4>=2 && i!==6) data[i*4+3]=0;
  const read=()=>confettiMap(data,4,3,grid,palette).work;
  assert.equal(read().matched,2);
  grid.cells[0]=null;
  assert.deepEqual(read().sections.map(s=>s.colours),[0,1]);
  assert.equal(read().total.drills,1);
});

test('quantity fitting can hide a contrasting isolated drill under one match',()=>{
  const palette=[{hex:'002020',count:97},{hex:'3c2020',count:3}];
  const data=image(10,10,(x,y)=>y===0 && x<3?69:33);
  for (let i=0;i<data.length;i+=4) data[i+1]=data[i+2]=32;
  data[4*44+1]+=25;
  // Opposing small shifts have the same channel spread as a strong
  // contrast, but neither channel has moved enough to split this block.
  data[4*77+1]+=12;
  data[4*77+2]-=13;
  const map=confettiMap(data,10,10,makeGrid(10,10,10,10),palette);
  assert.ok(map.fitted);
  assert.equal(map.work.total.confetti,4);
  assert.equal(map.work.sections[0].colours,2);
});
