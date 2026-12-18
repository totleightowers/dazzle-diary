import {geometry} from './progress-grid.js';

export function symbols(text) {
  if (typeof text!=='string' || text.length>524288) throw new Error('Use up to 512 KiB of labelled text.');
  if (!text.trim()) return [];
  const rows=text.trim().split(/\r?\n/).map(line=>line.trim().split(/\s+/));
  if (rows.length>1000 || rows[0].length>1000 || rows.length*rows[0].length>100000)
    throw new Error('Use a smaller chart (up to 100,000 cells).');
  if (rows.some(row=>row.length!==rows[0].length || row.some(x=>!x || x.length>64)))
    throw new Error('Use equal length rows and short labels separated by spaces.');
  return rows;
}

// Positions are flat row-major indices. A Map keeps unavailable, masked and
// neighbouring sections outside a region even when they carry the same label.
function metrics(group,stride) {
  const {known,unknown,blank}=group;
  const n=known.size,counts=new Map(),seen=new Set();
  let edges=0,changes=0,small=0,entropy=0;
  for (const [i,value] of known) {
    counts.set(value,(counts.get(value)||0)+1);
    for (const j of [i+1,i+stride]) {
      if (!known.has(j)) continue;
      edges++;
      if (known.get(j)!==value) changes++;
    }
    if (seen.has(i)) continue;
    const stack=[i];
    seen.add(i);
    let size=0;
    while (stack.length) {
      const pos=stack.pop();
      size++;
      for (const j of [pos-1,pos+1,pos-stride,pos+stride]) {
        if (!seen.has(j) && known.get(j)===value) {
          seen.add(j);
          stack.push(j);
        }
      }
    }
    if (size<=3) small+=size;
  }
  for (const count of counts.values()) entropy-=count/n*Math.log2(count/n);
  return {n,unknown,blank,edges,changes,coverage:n+unknown?n/(n+unknown):null,
    switches:edges?changes/edges:null,entropy:n?entropy:null,small:n?small/n:null};
}

export function analyse(text,grid) {
  const rows=symbols(text);
  if (!rows.length) return null;
  const width=rows[0].length, stride=width+1; // gap prevents wrapping at row ends
  const shape=grid?geometry(grid):null;
  const empty=()=>({known:new Map(),unknown:0,blank:0});
  const groups=Array.from({length:shape?shape.rows*shape.cols:1},empty), total=empty();
  const bucket=(x,len,size,step,n)=>Math.min(n-1,Math.floor((x+.5)*size/len/step));
  for (const [y,row] of rows.entries()) for (const [x,label] of row.entries()) {
    const index=!shape?0:bucket(y,rows.length,grid.height,grid.stepY,shape.rows)*shape.cols+
      bucket(x,width,grid.width,grid.stepX,shape.cols);
    for (const g of [groups[index],total]) {
      if (label==='.' || grid?.cells[index]===null) g.blank++;
      else if (label==='?') g.unknown++;
      else g.known.set(y*stride+x,label);
    }
  }
  return {total:metrics(total,stride),sections:groups.map(g=>metrics(g,stride)),cols:shape?.cols || 1};
}
