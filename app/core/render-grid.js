import { geometry, makeGrid } from './progress-grid.js';
import { rgb } from './colourstats.js';

// Full originals have their own cache names. The project flag alone can
// survive a restore without the file, or be unset on an imported gallery.
export function renderPictures(project, exists) {
  let covers;
  try {
    covers = Array.isArray(project.covers) ? project.covers : JSON.parse(project.covers || '[]');
  } catch { /* use the cover */ }
  const files = new Set([project.cover, ...(Array.isArray(covers) ? covers : [])]);
  return [...files].filter(f => typeof f === 'string' && !f.startsWith('own-') &&
    /^[^/\\]+-full3\.(?:jpg|png|webp|gif)$/i.test(f) && exists('covers/' + f));
}

// Project horizontal or vertical colour differences onto a single axis.
// Sampling a strip keeps the readback small even on a 5000px render.
export function profile(data, width, height, vertical) {
  const length = vertical ? height : width;
  const delta = vertical ? width * 4 : 4;
  const line = new Float64Array(length);
  for (let j = 0; j < (vertical ? width : height); j++) {
    let i = vertical ? j * 4 : j * width * 4;
    for (let k = 1; k < length; k++) {
      i += delta;
      line[k] += Math.abs(data[i]-data[i-delta]) +
        Math.abs(data[i+1]-data[i+1-delta]) + Math.abs(data[i+2]-data[i+2-delta]);
    }
  }
  return line;
}

// Shop renders can be resized to a fixed width, leaving e.g. 14.706 pixels
// per drill. Fold the whole profile by drill count, rounding only the bin
// within a tile. Rounding the pitch itself would drift across the picture.
function repeatScore(line, count, requireEdge=true) {
  const bins = Math.floor(line.length/count);
  const phase = new Float64Array(bins);
  const samples = new Uint32Array(bins);
  let total = 0, squares = 0;
  for (let i=1; i<line.length; i++) {
    const k = Math.round(i*count*bins/line.length)%bins;
    phase[k] += line[i];
    samples[k]++;
    total += line[i];
    squares += line[i]*line[i];
  }
  const mean = total / (line.length-1);
  const variance = squares - total*mean;
  if (variance <= 0) return 0;
  let explained = 0;
  for (let k=0; k<bins; k++) {
    if (!samples[k]) continue;
    phase[k] /= samples[k];
    explained += samples[k]*(phase[k]-mean)**2;
  }
  // Rounded drills can have softer boundaries. Keep the stronger edge
  // requirement near the 8px JPEG block size to reject compression patterns.
  const edge = Math.max(phase[0],phase[1],phase[bins-1]);
  if (requireEdge && edge < mean*(bins<=9 ? 1.6 : 1.35)) return 0;
  return explained / variance;
}

export function detectGrid(x,y) {
  // Search the shorter side first. Equal spacing determines the count
  // on the other axis, allowing for rounding the image dimensions to pixels.
  const [short,long] = x.length<=y.length ? [x,y] : [y,x];
  if (short.length<80 || long.length>16384) return;
  const candidates = [];
  const limit = Math.min(short.length/5,Math.ceil(Math.sqrt(400000*short.length/long.length)));
  for (let n=Math.floor(limit); n>=16; n--) {
    const step = short.length/n;
    if (step>64) break;
    const m = Math.round(long.length/step);
    if (n*m>400000 || Math.abs(short.length-long.length*n/m)>0.75) continue;
    const score = repeatScore(short,n);
    if (score<0.5) continue;
    const both = Math.min(score,repeatScore(long,m));
    if (both>=0.5) candidates.push({n,m,step,score:both});
  }
  const best = Math.max(...candidates.map(c=>c.score));
  const match = candidates.find(c=>c.score>=0.9*best);
  if (!match) return;
  const {n,m,step,score} = match;
  // Avoid grouping a finer, under-resolved grid into larger blocks.
  for (let factor=2; step/factor>=2; factor++) {
    if (repeatScore(short,n*factor,false)>=0.9*score &&
        repeatScore(long,m*factor,false)>=0.9*score) return;
  }
  const [cols,rows] = short===x ? [n,m] : [m,n];
  return {cols,rows,step,score};
}

// Average nine equally spaced samples per drill to reduce facet highlights.
// Transparent areas cannot supply a reliable colour.
export function drillColours(data, cols, rows) {
  const result=new Uint8ClampedArray(4*cols*rows);
  for (let y=0; y<rows; y++) for (let x=0; x<cols; x++) {
    const start=4*(y*9*cols+x*3);
    let r=0, g=0, b=0, a=255;
    for (let j=0; j<3; j++) for (let i=0; i<3; i++) {
      const k=start+4*(j*cols*3+i);
      r+=data[k]; g+=data[k+1]; b+=data[k+2];
      a=Math.min(a,data[k+3]);
    }
    const k=4*(y*cols+x);
    result[k]=r/9; result[k+1]=g/9; result[k+2]=b/9; result[k+3]=a;
  }
  return result;
}

// Missing swatches still count towards the kit total. Only usable shades
// participate in matching, and the preview reports any gaps separately.
export function kitPalette(colours) {
  if (!Array.isArray(colours) || colours.length<2) return null;
  const shades=new Set();
  for (const colour of colours) {
    const value=typeof colour?.hex==='string' && rgb(colour.hex);
    if (!value) continue;
    const [r,g,b]=value;
    shades.add((r<<16)|(g<<8)|b);
  }
  // Identical swatches cannot distinguish finishes. Sorting makes ties
  // independent of the order the shop listed the drills in.
  return shades.size<2 ? null : [...shades].sort((a,b)=>a-b);
}

function nearestIndex(rgba, offset, palette, bias) {
  const r=rgba[offset], g=rgba[offset+1], b=rgba[offset+2];
  let best=Infinity, index=0;
  for (let i=0; i<palette.length; i++) {
    const c=palette[i];
    const distance=(r-(c>>16))**2 + (g-((c>>8)&255))**2 + (b-(c&255))**2;
    if (!distance) return i;
    const cost=distance+(bias ? bias[i] : 0);
    if (cost<best) {
      best=cost;
      index=i;
    }
  }
  return index;
}

// A render can lighten a dark swatch or shift two shades towards each
// other. Use the kit's quantities as a bounded preference, never a quota.
// Learn on a small sample of the full render before masking individual cuts.
function fitShades(rgba, palette, colours) {
  const n=rgba.length/4, counts=new Float64Array(palette.length);
  let total=0;
  for (const c of colours) {
    if (!Number.isSafeInteger(c?.count) || c.count<0) return null;
    const colour=rgb(c.hex);
    if (!colour) continue;
    const [r,g,b]=colour;
    const i=palette.indexOf((r<<16)|(g<<8)|b);
    if (i<0) return null;
    counts[i]+=c.count;
    total+=c.count;
  }
  // Some designs include unpainted areas. Their quantities cannot be
  // compared to the full rectangular grid. Allow for DAC's rounding.
  if (!total || Math.abs(total-n)>n*.05) return null;
  const m=Math.min(n,4096);
  // Vary the point inside each equal-sized interval deterministically.
  // A fixed stride can repeatedly sample the same columns of a striped kit.
  const offsets=new Uint32Array(m);
  for (let j=0;j<m;j++) {
    const fraction=(.5+j*.61803398875)%1;
    offsets[j]=4*Math.floor((j+fraction)*n/m);
    if (rgba[offsets[j]+3]!==255) return null;
  }
  const bias=new Float64Array(palette.length), seen=new Uint32Array(palette.length);
  let best=null, bestError=Infinity;
  for (let pass=0;pass<=10;pass++) {
    seen.fill(0);
    for (let j=0;j<m;j++) {
      seen[nearestIndex(rgba,offsets[j],palette,bias)]++;
    }
    let error=0;
    for (let i=0;i<palette.length;i++) error+=Math.abs(seen[i]/m-counts[i]/total);
    if (error<bestError) {
      best=pass ? bias.slice() : null;
      bestError=error;
    }
    if (error<.1 || pass===10) break;
    // Raise the cost of overrepresented shades, damp each successive
    // correction and keep rare shades finite even if never sampled.
    const rate=240/(1+.3*pass);
    for (let i=0;i<palette.length;i++) {
      const shift=rate*Math.log((seen[i]+.5)/(m*counts[i]/total+.5));
      bias[i]=Math.max(-1600,Math.min(1600,bias[i]+shift));
    }
  }
  return best;
}

function nearSwatch(rgba, k, c) {
  return (rgba[k]-(c>>16))**2+(rgba[k+1]-((c>>8)&255))**2+(rgba[k+2]-(c&255))**2<=5*5;
}

// Facets can shift all three channels together. Average only very similar
// neighbours, within this cut, and always read from the original samples.
// A lone contrasting drill needs no neighbours to keep its colour.
function reduceGlare(rgba, cols, region, shades, palette, bias) {
  const result=new Uint8ClampedArray(rgba);
  for (let i=0;i<region.length;i++) {
    const cut=region[i], k=4*i, x=i%cols;
    const r=rgba[k], g=rgba[k+1], b=rgba[k+2];
    if (cut<0) continue;
    shades[i]=palette[nearestIndex(rgba,k,palette,bias)];
    if (nearSwatch(rgba,k,shades[i])) continue;
    let red=r, green=g, blue=b, count=1;
    for (let y=-1;y<=1;y++) for (let dx=-1;dx<=1;dx++) {
      const j=i+y*cols+dx;
      if (j===i || x+dx<0 || x+dx>=cols || region[j]!==cut) continue;
      const a=4*j;
      const dr=rgba[a]-r, dg=rgba[a+1]-g, db=rgba[a+2]-b;
      if (dr*dr+dg*dg+db*db>18*18 || Math.max(dr,dg,db)-Math.min(dr,dg,db)>8) continue;
      red+=rgba[a]; green+=rgba[a+1]; blue+=rgba[a+2];
      count++;
    }
    if (count>=3) {
      result[k]=red/count; result[k+1]=green/count; result[k+2]=blue/count;
      if (result[k]!==r || result[k+1]!==g || result[k+2]!==b)
        shades[i]=palette[nearestIndex(result,k,palette,bias)];
    }
  }
  return result;
}

// Sparkle or compression can move nearly identical samples either side of
// the midpoint between two shades. For subtle changes, require the samples
// to span at least half the gap in the direction of the matched colours.
function changed(rgba, shades, i, j, fitted) {
  const x=4*i, y=4*j;
  const dr=rgba[x]-rgba[y], dg=rgba[x+1]-rgba[y+1], db=rgba[x+2]-rgba[y+2];
  const delta=Math.max(Math.abs(dr),Math.abs(dg),Math.abs(db));
  // Quantity fitting can map two genuinely different colours to one
  // swatch. A large change in channel balance survives a brightness shift.
  if (shades && shades[i]===shades[j])
    return fitted && delta>=20 && Math.max(dr,dg,db)-Math.min(dr,dg,db)>=20;
  if (delta>=(fitted?23:28)) return true;
  if (!shades) return false;
  const a=shades[i], b=shades[j];
  // A shifted boundary can split a uniform patch under small highlights.
  // Closely matched samples still have to span half the swatch gap.
  if (fitted && delta<13 && !(nearSwatch(rgba,x,a) && nearSwatch(rgba,y,b))) return false;
  const r=(a>>16)-(b>>16), g=((a>>8)&255)-((b>>8)&255), blue=(a&255)-(b&255);
  return 2*(dr*r+dg*g+db*blue) >= r*r+g*g+blue*blue;
}

// Runs must fit inside a cut. Count only complete placements, so changing
// tool size can reuse the two run-length histograms without reading the image.
export function placementStats(section, size=3) {
  if (!Number.isInteger(size) || size<2) throw new Error('Choose a multiplacer size of at least two.');
  const {drills,confetti,blocking,colours}=section;
  function covered(runs) {
    let total=0;
    for (const [length,count] of runs) total+=(length-length%size)*count;
    return total;
  }
  return {drills,confetti,blocking,colours,horizontal:covered(section.horizontal),vertical:covered(section.vertical)};
}

// A kit can have two finishes with the same swatch, or codes with no
// swatch at all. Only the per-cut estimates need to identify them by eye.
function kitColourCount(project,colours) {
  const listed=Number(project.colors);
  const codes=new Set();
  for (const entry of colours || []) {
    if (entry?.code) codes.add(entry.code+'|'+(entry.finish||''));
  }
  if (project.local_legend?.confirmed && codes.size) return codes.size;
  return Number.isSafeInteger(listed) && listed>0 ? listed : codes.size;
}

function workMap(rgba, shades, region, cols, count, kitCount, fitted) {
  const empty=()=>({drills:0,confetti:0,blocking:0,horizontal:new Map(),vertical:new Map()});
  const sections=Array.from({length:count},empty), total=empty();
  const n=region.length;
  const labels=new Int32Array(n), queue=new Int32Array(n);
  const same=(i,j)=>!changed(rgba,shades,i,j,fitted);
  const seen=sections.map(()=>new Set()), all=new Set();
  if (shades) for (let i=0; i<n; i++) {
    if (region[i]<0) continue;
    all.add(shades[i]);
  }
  total.colours=kitCount || all.size;
  const votes=new Map();
  // Flood from a fixed sample as well as checking the immediate neighbour.
  // This prevents a slow gradient joining two very different colours.
  for (let start=0; start<n; start++) {
    const cut=region[start];
    if (cut<0 || labels[start]) continue;
    const label=start+1;
    let area=1;
    queue[0]=start;
    labels[start]=label;
    function visit(i,j) {
      if (!labels[j] && region[j]===cut && same(i,j) && same(start,j)) {
        labels[j]=label;
        queue[area++]=j;
      }
    }
    for (let k=0;k<area;k++) {
      const i=queue[k], x=i%cols;
      if (x) visit(i,i-1);
      if (x+1<cols) visit(i,i+1);
      if (i>=cols) visit(i,i-cols);
      if (i+cols<n) visit(i,i+cols);
    }
    // Within a visually continuous patch, don't count every flicker
    // across a palette boundary as another colour. Exact matches always
    // count, and a one-drill patch gets its own vote like any other.
    if (shades) {
      votes.clear();
      let best=0, winner=0, exact=false;
      for (let k=0;k<area;k++) {
        const i=queue[k], c=shades[i], offset=4*i;
        if (c===((rgba[offset]<<16)|(rgba[offset+1]<<8)|rgba[offset+2])) {
          seen[cut].add(c);
          exact=true;
        }
        const support=(votes.get(c)||0)+1;
        votes.set(c,support);
        if (support>best || (support===best && c<winner)) {
          best=support;
          winner=c;
        }
      }
      if (!exact) seen[cut].add(winner);
    }
    let square=false;
    for (let k=0;area>=9 && k<area && !square;k++) {
      const i=queue[k];
      square=i%cols!==0 && i>=cols && labels[i-1]===label &&
        labels[i-cols]===label && labels[i-cols-1]===label;
    }
    const s=sections[cut];
    s.drills+=area;
    if (area<=3) s.confetti+=area;
    if (area>=9 && square) s.blocking+=area;
  }
  sections.forEach((section,i)=>{section.colours=seen[i].size;});
  function record(runs,length) {
    if (length>=2) runs.set(length,(runs.get(length)||0)+1);
  }
  // Scan each direction independently, with no row wrapping or bridging gaps.
  function scan(offset,stride,length,axis) {
    let start=offset;
    for (let k=1; k<=length; k++) {
      const i=offset+k*stride;
      const cut=region[start];
      if (cut>=0 && k<length && region[i]===cut && same(i,i-stride) && same(i,start)) continue;
      if (cut>=0) record(sections[cut][axis],(i-start)/stride);
      start=i;
    }
  }
  for (let i=0;i<n;i+=cols) scan(i,1,cols,'horizontal');
  for (let x=0;x<cols;x++) scan(x,cols,n/cols,'vertical');
  for (const section of sections) {
    total.drills+=section.drills;
    total.confetti+=section.confetti;
    total.blocking+=section.blocking;
    for (const axis of ['horizontal','vertical']) {
      for (const [length,num] of section[axis]) total[axis].set(length,(total[axis].get(length)||0)+num);
    }
  }
  return {total,sections,matched:all.size};
}

// Saved sections always win. A temporary grid never enables progress tracking.
export function previewCuts(project) {
  if (project.grid) return project.grid;
  const cm=inches=>Math.round(inches*254)/100;
  try {
    return makeGrid(cm(project.width_in),cm(project.height_in),10,10);
  } catch { return null; } // Missing dimensions or too many sections.
}

export function confettiMap(rgba, cols, rows, grid, colours, project={}) {
  const list=Array.isArray(colours) ? colours : [];
  const kitCount=kitColourCount(project,list);
  const palette=kitPalette(list);
  const missingSwatches=Math.max(kitCount,list.length)-list.filter(c=>rgb(c?.hex)).length;
  const bias=palette && fitShades(rgba,palette,list);
  const shades=palette ? new Uint32Array(cols*rows) : null;
  const shape=grid ? geometry(grid) : {cols:Math.min(8,cols),rows:Math.min(8,rows)};
  const sections=Array.from({length:shape.cols*shape.rows},()=>({pairs:0,changes:0}));
  const bucket=(pos,n,count,span,step)=>Math.min(count-1,Math.floor((pos+0.5)/n*(grid?span/step:count)));
  let pairs=0, changes=0;
  const region=new Int32Array(cols*rows);
  function compare(i,j) {
    const a=region[i], b=region[j];
    if (a<0 || b<0) return;
    const diff = Number(changed(rgba,shades,i,j,!!bias));
    pairs++;
    changes+=diff;
    if (a===b) {
      sections[a].pairs++;
      sections[a].changes+=diff;
    }
  }
  for (let y=0,i=0; y<rows; y++) {
    const row=bucket(y,rows,shape.rows,grid?.height,grid?.stepY);
    for (let x=0;x<cols;x++,i++) {
      const index=row*shape.cols+bucket(x,cols,shape.cols,grid?.width,grid?.stepX);
      region[i]=grid?.cells[index]===null || rgba[4*i+3]<255 ? -1 : index;
    }
  }
  if (shades) rgba=reduceGlare(rgba,cols,region,shades,palette,bias);
  for (let i=0;i<region.length;i++) {
    if (i%cols) compare(i,i-1);
    if (i>=cols) compare(i,i-cols);
  }
  const work=workMap(rgba,shades,region,cols,sections.length,kitCount,!!bias);
  return {pairs,changes,sections,work,kitCount,missingSwatches,fitted:!!bias,paletteSize:palette?.length || 0,cols:shape.cols,rows:shape.rows,
    widths:shape.widths || Array(shape.cols).fill(1), heights:shape.heights || Array(shape.rows).fill(1)};
}
