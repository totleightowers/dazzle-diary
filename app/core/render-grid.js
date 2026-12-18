import { geometry } from './progress-grid.js';

// Full originals have their own cache names. The project flag alone can
// survive a restore without the file, or be unset on an imported gallery.
export function renderPictures(project, exists) {
  let covers;
  try { covers = JSON.parse(project.covers || '[]'); } catch { /* use the cover */ }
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

// Look for the smallest repeated drill tile which explains the pattern on
// BOTH axes. Reject crops, rescaled artwork and weak or off-centre repeats.
function repeatScore(line, step) {
  const phase = new Float64Array(step);
  let total = 0, squares = 0;
  for (let i=1; i<line.length; i++) {
    phase[i%step] += line[i];
    total += line[i];
    squares += line[i]*line[i];
  }
  const mean = total / (line.length-1);
  const variance = squares - total*mean;
  if (variance <= 0) return 0;
  let explained = 0;
  for (let k=0; k<step; k++) {
    const n = line.length/step - (k===0 ? 1 : 0);
    phase[k] /= n;
    explained += n*(phase[k]-mean)**2;
  }
  if (Math.max(phase[0],phase[1],phase[step-1]) < mean*1.6) return 0;
  return explained / variance;
}

export function detectGrid(x,y) {
  const candidates = [];
  for (let step=2; step<=64; step++) {
    const cols=x.length/step, rows=y.length/step;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) ||
        Math.min(cols,rows)<16) continue;
    const score=Math.min(repeatScore(x,step),repeatScore(y,step));
    if (score>=0.5) candidates.push({cols,rows,step,score});
  }
  const best=Math.max(...candidates.map(c=>c.score));
  const match=candidates.find(c=>c.score>=0.9*best);
  if (match && match.step>=5 && match.cols*match.rows<=400000) return match;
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

// This measures visible contrast, never actual symbol identity.
export function confettiMap(rgba, cols, rows, grid) {
  const shape=grid ? geometry(grid) : {cols:Math.min(8,cols),rows:Math.min(8,rows)};
  const sections=Array.from({length:shape.cols*shape.rows},()=>({pairs:0,changes:0}));
  const bucket=(pos,n,count,span,step)=>Math.min(count-1,Math.floor((pos+0.5)/n*(grid?span/step:count)));
  let pairs=0, changes=0;
  const region=new Int32Array(cols*rows);
  function compare(i,j) {
    const a=region[i], b=region[j];
    if (a<0 || b<0) return;
    const x=4*i, y=4*j;
    const diff = Math.max(Math.abs(rgba[x]-rgba[y]),Math.abs(rgba[x+1]-rgba[y+1]),
      Math.abs(rgba[x+2]-rgba[y+2])) >= 28 ? 1 : 0;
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
      if (x) compare(i,i-1);
      if (y) compare(i,i-cols);
    }
  }
  return {pairs,changes,sections,cols:shape.cols,rows:shape.rows,
    widths:shape.widths || Array(shape.cols).fill(1), heights:shape.heights || Array(shape.rows).fill(1)};
}
