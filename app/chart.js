import { renderPictures, profile, detectGrid, drillColours, confettiMap } from './core/render-grid.js';

export const fullPictures = project =>
  renderPictures(project, path => window.LogbookNative?.exists?.(path));

function measure(image, grid, kitColours) {
  const w=image.naturalWidth, h=image.naturalHeight;
  if (!w || !h || Math.max(w,h)>16384) return null;
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  function read(width,height) {
    canvas.width=width;
    canvas.height=height;
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(image,0,0,width,height);
    return ctx.getImageData(0,0,width,height).data;
  }
  try {
    const x=profile(read(w,79),w,79,false);
    const y=profile(read(79,h),79,h,true);
    const size=detectGrid(x,y);
    if (!size) return null;
    const {cols,rows}=size;
    const colours=drillColours(read(cols*3,rows*3),cols,rows);
    const map=confettiMap(colours,cols,rows,grid,kitColours);
    return {map,cols,rows};
  } finally {
    canvas.width=canvas.height=0;
  }
}

function showMap(out,{map,cols,rows},saved) {
  const pct=r=>Math.round(100*r.changes/r.pairs);
  const tracks=spans=>spans.map(n=>`minmax(32px,${n}fr)`).join(' ');
  const coord=i=>`Row ${1+Math.floor(i/map.cols)}, column ${1+i%map.cols}`;
  let busiest=-1;
  const cells=map.sections.map((r,i)=>{
    if (!r.pairs) return `<span aria-label="${coord(i)}, unavailable">–</span>`;
    if (busiest<0 || pct(r)>pct(map.sections[busiest])) busiest=i;
    const n=pct(r);
    const level=n<10?0:n<20?1:n<35?2:n<50?3:4;
    return `<span data-level="${level}" aria-label="${coord(i)}, ${n}%">${n}</span>`;
  }).join('');
  const method=map.paletteSize
    ? `<strong>Kit palette</strong> · Each drill is matched to the nearest of ${map.paletteSize} saved shades.`
    : '<strong>Visual estimate</strong> · Using the picture alone. Palette matching needs a swatch for every drill colour and at least two distinct shades.';
  out.innerHTML=`<h3>About ${pct(map)}% of neighbours ${map.paletteSize?'match different shades':'look different'}</h3>
    <p>${method}</p>
    <p>Estimated from a ${cols} × ${rows} drill grid. Check that the picture matches your kit.</p>
    ${busiest<0?'':`<p>${saved?'Your saved sections, in canvas order':'An 8 × 8 preview, in picture order'}. Higher numbers mean more visible colour changes (%). A dash means no comparison.</p>
      <div class="confetti-scroll"><div class="confetti-map" style="grid-template-columns:${tracks(map.widths)};grid-template-rows:${tracks(map.heights)};aspect-ratio:${cols}/${rows}">${cells}</div></div>
      ${pct(map.sections[busiest])>0?`<p>${coord(busiest)} is among the busiest at ${pct(map.sections[busiest])}%.</p>`:''}`}
    <p>Similar colours can blend together and sparkle can add contrast. This is a visual guide. It doesn’t change your progress or predicted finish.</p>`;
}

export function chartPage(root,bar,project,kitColours) {
  const files=fullPictures(project);
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div>
    <div class="scroll pad stack" style="padding-block:16px 32px">
      ${files.length?`<p>Look for areas with lots of colour changes. Only full-size shop pictures saved on this device are checked.</p>
        ${files.length>1?`<label class="tool-fields">Shop picture<select id="render-choice">
          ${files.map((_,i)=>`<option value="${i}">Picture ${i+1} of ${files.length}</option>`).join('')}
        </select></label>`:''}
        <img id="render-preview" alt="Selected shop picture" style="width:100%;height:160px;object-fit:contain;flex:none">
        <div id="chart-result" class="panel pad-in" aria-live="polite"></div>`:
      '<p>A full-size shop picture saved on this device is needed for a preview.</p>'}
    </div></div>`;
  if (!files.length) return;
  const image=document.getElementById('render-preview');
  const choice=document.getElementById('render-choice');
  const out=document.getElementById('chart-result');
  let revision=0;
  async function check(start,automatic=false) {
    const token=++revision;
    let unreadable=0, emptyGrid=false;
    const emptyMessage='Grid found, but there are no visible neighbours to compare. Check for excluded sections or transparent areas.';
    for (let i=start; i<files.length; i++) {
      if (choice) choice.value=String(i);
      out.textContent=`Checking picture ${i+1} of ${files.length}…`;
      image.src='/covers/'+encodeURIComponent(files[i]);
      try {
        await image.decode();
        if (token!==revision || !image.isConnected) return;
        const result=measure(image,project.grid,kitColours);
        if (result?.map.pairs) return showMap(out,result,!!project.grid);
        if (result) {
          emptyGrid=true;
          if (automatic) continue;
          out.textContent=emptyMessage;
          return;
        }
        out.textContent=`No clear drill grid detected in this full-size picture (${image.naturalWidth} × ${image.naturalHeight} pixels).`;
        if (choice) out.textContent+=' Try the picture that shows the whole design with individual drills.';
      } catch {
        if (token!==revision || !image.isConnected) return;
        unreadable++;
        out.textContent='Couldn’t read this picture. Check the saved shop pictures in Settings.';
      }
      if (!automatic) return;
    }
    if (emptyGrid) {
      out.textContent=emptyMessage;
    } else if (files.length>1) {
      out.textContent=unreadable===files.length
        ? 'Couldn’t read the saved shop pictures. Check them in Settings.'
        : `No clear drill grid detected after checking all ${files.length} full-size shop pictures.`+
          (unreadable ? ` Couldn’t read ${unreadable} of them.` : '');
    }
  }
  if (choice) choice.onchange=()=>check(Number(choice.value));
  check(0,true);
}
