import { geometry } from './progress-grid.js';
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

// Missing shades could force unrelated drills into the same bucket. Use
// the visual estimate for the whole picture if the legend is incomplete.
function kitPalette(colours) {
  if (!Array.isArray(colours) || colours.length<2) return null;
  const shades=new Set();
  for (const colour of colours) {
    const value=typeof colour?.hex==='string' && rgb(colour.hex);
    if (!value) return null;
    const [r,g,b]=value;
    shades.add((r<<16)|(g<<8)|b);
  }
  // Identical swatches cannot distinguish finishes. Sorting makes ties
  // independent of the order the shop listed the drills in.
  return shades.size<2 ? null : [...shades].sort((a,b)=>a-b);
}

function nearestShade(rgba, offset, palette) {
  const r=rgba[offset], g=rgba[offset+1], b=rgba[offset+2];
  let best=Infinity, shade;
  for (let i=0; i<palette.length; i++) {
    const c=palette[i];
    const distance=(r-(c>>16))**2 + (g-((c>>8)&255))**2 + (b-(c&255))**2;
    if (distance<best) {
      best=distance;
      shade=c;
      if (!distance) break;
    }
  }
  return shade;
}

// Sparkle or compression can move nearly identical samples either side of
// the midpoint between two shades. For subtle changes, require the samples
// to span at least half the gap in the direction of the matched colours.
function changed(rgba, shades, i, j) {
  if (shades && shades[i]===shades[j]) return false;
  const x=4*i, y=4*j;
  const dr=rgba[x]-rgba[y], dg=rgba[x+1]-rgba[y+1], db=rgba[x+2]-rgba[y+2];
  if (Math.max(Math.abs(dr),Math.abs(dg),Math.abs(db))>=28) return true;
  if (!shades) return false;
  const a=shades[i], b=shades[j];
  const r=(a>>16)-(b>>16), g=((a>>8)&255)-((b>>8)&255), blue=(a&255)-(b&255);
  return 2*(dr*r+dg*g+db*blue) >= r*r+g*g+blue*blue;
}

// Both estimates use the same neighbours, sections and exclusions.
export function confettiMap(rgba, cols, rows, grid, colours) {
  const palette=kitPalette(colours);
  const shades=palette ? new Uint32Array(cols*rows) : null;
  const shape=grid ? geometry(grid) : {cols:Math.min(8,cols),rows:Math.min(8,rows)};
  const sections=Array.from({length:shape.cols*shape.rows},()=>({pairs:0,changes:0}));
  const bucket=(pos,n,count,span,step)=>Math.min(count-1,Math.floor((pos+0.5)/n*(grid?span/step:count)));
  let pairs=0, changes=0;
  const region=new Int32Array(cols*rows);
  function compare(i,j) {
    const a=region[i], b=region[j];
    if (a<0 || b<0) return;
    const diff = Number(changed(rgba,shades,i,j));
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
      if (shades && region[i]>=0) shades[i]=nearestShade(rgba,4*i,palette);
      if (x) compare(i,i-1);
      if (y) compare(i,i-cols);
    }
  }
  return {pairs,changes,sections,paletteSize:palette?.length || 0,cols:shape.cols,rows:shape.rows,
    widths:shape.widths || Array(shape.cols).fill(1), heights:shape.heights || Array(shape.rows).fill(1)};
}
