import {withEstimatedDrills} from './estimate.js';

export function dimensions(p,rotated=false) {
  const x=Number(p.width_in)*2.54, y=Number(p.height_in)*2.54;
  if (![x,y,x*y].every(n=>Number.isFinite(n)&&n>0)) return null;
  return {width:rotated?y:x,height:rotated?x:y,area:x*y};
}

// Each preview occupies the same square. One percent of its width always means
// the same length, even when two projects have very different aspect ratios.
export function compare(items) {
  const sizes=items.map(x=>dimensions(x.project,x.rotated));
  const reference=sizes.find(Boolean);
  const side=Math.max(0,...sizes.filter(Boolean).flatMap(s=>[s.width,s.height]));
  return items.map((x,i)=>{
    const size=sizes[i];
    if (!size) return null;
    const p=withEstimatedDrills(x.project);
    return {...size,side,ratio:size.area/reference.area,drills:p.drills,estimated:!!p.drills_estimated};
  });
}
