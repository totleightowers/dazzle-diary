import { kitPalette, renderPictures, profile, detectGrid, drillColours, confettiMap, previewCuts, placementStats } from './core/render-grid.js';

export const fullPictures = project =>
  renderPictures(project, path => window.LogbookNative?.exists?.(path));

function measure(image) {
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
    return {colours,cols,rows};
  } finally {
    canvas.width=canvas.height=0;
  }
}

const metrics=[
  ['confetti','Confetti','Drills in tiny groups of 1–3, joined along their sides.'],
  ['blocking','Colour blocking','Drills in groups of 9 or more with at least one solid 2 × 2 patch.'],
  ['horizontal','Horizontal','Drills you could place in full groups across a row.'],
  ['vertical','Vertical','Drills you could place in full groups down a column.'],
  ['colours','Number of colours','Each cut estimates the distinct colours you’ll need there.']
];

function showMap(out,image,{cols,rows},map,layout) {
  const method=`${map.missingSwatches?'Partial palette':'Kit palette'}${map.fitted?' + quantities':''} · Matched ${map.work.matched} of ${map.paletteSize} shades`+
    (map.missingSwatches?` · ${map.missingSwatches} missing swatch${map.missingSwatches===1?'':'es'}`:'');
  const tracks=spans=>spans.map(n=>`minmax(0,${n}fr)`).join(' ');
  const coord=i=>`Row ${1+Math.floor(i/map.cols)}, column ${1+i%map.cols}`;
  let active=0, selected=-1;
  out.removeAttribute('aria-live');
  out.innerHTML=`<p>${method} · ${cols} × ${rows} drill grid</p>
    <label class="tool-fields">Multiplacer<select id="placer">
      ${Array.from({length:14},(_,i)=>`<option value="${i+2}" ${i===1?'selected':''}>${i+2} drills</option>`).join('')}
    </select></label>
    <h3 aria-live="polite"></h3>
    <div class="confetti-metrics">${metrics.map(([,name])=>`<button>${name}<strong></strong></button>`).join('')}</div>
    <p id="metric-help"></p>
    <p id="map-key"></p>
    <div class="confetti-tools">
      <button id="whole">Whole kit</button>
      <button id="zoom-map" aria-pressed="false">Enlarge</button>
      <button id="toggle-map" aria-pressed="true">Show grid</button>
    </div>
    <div class="confetti-scroll"><div class="confetti-render"><div class="confetti-map" style="grid-template-columns:${tracks(map.widths)};grid-template-rows:${tracks(map.heights)}">
      ${map.work.sections.map(()=>'<button><span></span></button>').join('')}
    </div></div></div>
    <p>Tap a measure to map it, then a cut to see its estimates. Darker labels mean higher values. Enlarge to see small cuts. A dash marks an empty cut.</p>
    <p>Similar colours can hide different symbols. Check the canvas before loading your pen.</p>
    <p>Perforations may differ from the grid. Each direction is a separate option. Percentages can overlap. Your progress and finish estimate stay the same.</p>`;
  const find=selector=>out.querySelector(selector);
  const placer=find('#placer'), board=find('.confetti-map'), whole=find('#whole');
  const render=find('.confetti-render'), zoom=find('#zoom-map'), toggle=find('#toggle-map');
  // Keep the decoded original at its natural aspect ratio, including clipped edge cuts.
  render.prepend(image);
  zoom.onclick=()=>{
    const enlarged=render.classList.toggle('enlarged');
    zoom.setAttribute('aria-pressed',enlarged);
    zoom.textContent=enlarged?'Fit width':'Enlarge';
    const width=Math.max(map.cols,map.rows*image.naturalWidth/image.naturalHeight)*60;
    render.style.minWidth=enlarged?Math.min(4096,Math.ceil(width))+'px':'';
    if (selected>=0 && !board.hidden) {
      const cell=board.children[selected], viewport=render.parentElement;
      viewport.scrollLeft=cell.offsetLeft+(cell.offsetWidth-viewport.clientWidth)/2;
      viewport.scrollTop=cell.offsetTop+(cell.offsetHeight-viewport.clientHeight)/2;
    }
  };
  function showGrid(visible) {
    board.hidden=!visible;
    toggle.setAttribute('aria-pressed',visible);
  }
  toggle.onclick=()=>showGrid(board.hidden);
  const cards=out.querySelectorAll('.confetti-metrics button');
  const stats=s=>placementStats(s,Number(placer.value));
  const value=(s,key)=>key==='colours' ? s.colours : Math.round(100*s[key]/s.drills);
  const maxColours=Math.max(...map.work.sections.map(s=>s.colours));
  function summary() {
    const s=stats(selected<0 ? map.work.total : map.work.sections[selected]);
    find('h3').textContent=`${selected<0?'Whole kit':coord(selected)} · ${s.drills.toLocaleString()} drills`;
    whole.disabled=selected<0;
    cards.forEach((button,i)=>{
      button.setAttribute('aria-pressed',i===active);
      const key=metrics[i][0];
      button.querySelector('strong').textContent=value(s,key)+(key==='colours'?'':'%');
    });
  }
  function select(index) {
    if (selected>=0) board.children[selected].setAttribute('aria-pressed',false);
    selected=index;
    if (index>=0) board.children[index].setAttribute('aria-pressed',true);
    summary();
  }
  function update() {
    summary();
    const [key,name,help]=metrics[active];
    const count=key==='colours';
    find('#metric-help').textContent=count && map.kitCount
      ? `Whole kit · ${map.kitCount} colours on file. ${help}` : help;
    find('#map-key').textContent=`${name}${count?'':' (%)'} · ${layout} · ${map.cols} columns × ${map.rows} rows from top left`;
    map.work.sections.forEach((section,i)=>{
      const button=board.children[i];
      if (!section.drills) {
        button.firstElementChild.textContent='–';
        button.disabled=true;
        button.setAttribute('aria-label',coord(i)+', unavailable');
        return;
      }
      const n=value(stats(section),key);
      button.firstElementChild.textContent=n;
      const label=count ? `${n} ${n===1?'colour':'colours'}` : `${name} ${n}%`;
      button.setAttribute('aria-label',`${coord(i)}, ${label}`);
      button.setAttribute('aria-pressed',i===selected);
      // Scale counts to the busiest cut, with a single shade always light.
      const level=count ? (n-1)*5/Math.max(1,maxColours) : n/(key==='confetti'?5:20);
      button.dataset.level=String(Math.min(4,Math.floor(level)));
    });
  }
  Array.from(board.children).forEach((button,i)=>button.onclick=()=>select(selected===i?-1:i));
  cards.forEach((button,i)=>button.onclick=()=>{active=i;showGrid(true);update();});
  placer.onchange=update;
  whole.onclick=()=>select(-1);
  update();
}

export function chartPage(root,bar,project,kitColours) {
  const files=fullPictures(project);
  const unavailable=!files.length ? 'A full-size shop picture saved on this device is needed for a preview.'
    : !kitPalette(kitColours) ? 'Confetti preview needs at least two distinct colour swatches in the drill list.' : '';
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div>
    <div class="scroll pad stack" style="padding-block:16px 32px">
      ${unavailable?`<p>${unavailable}</p>`:`<p>Estimate colours, confetti, blocks and multiplacer runs from your kit’s swatches and a full-size shop picture.</p>
        ${files.length>1?`<label class="tool-fields">Shop picture<select id="render-choice">
          ${files.map((_,i)=>`<option value="${i}">Picture ${i+1} of ${files.length}</option>`).join('')}
        </select></label>`:''}
        <img id="render-preview" alt="Selected shop picture">
        <div id="chart-result" class="panel pad-in" aria-live="polite"></div>`}
    </div></div>`;
  if (unavailable) return;
  const image=document.getElementById('render-preview');
  const choice=document.getElementById('render-choice');
  const out=document.getElementById('chart-result');
  let revision=0;
  async function check(start,automatic=false) {
    out.before(image);
    out.setAttribute('aria-live','polite');
    const token=++revision;
    let unreadable=0, emptyGrid=false;
    const emptyMessage='Grid found, but there are no visible drills. Check for excluded sections or transparent areas.';
    for (let i=start; i<files.length; i++) {
      if (choice) choice.value=String(i);
      out.textContent=`Checking picture ${i+1} of ${files.length}…`;
      image.src='/covers/'+encodeURIComponent(files[i]);
      try {
        await image.decode();
        if (token!==revision || !image.isConnected) return;
        const result=measure(image);
        if (result) {
          const grid=previewCuts(project);
          const layout=project.grid?'Saved sections':grid?'Approx. 10 × 10 cm cuts':'Equal sections';
          const map=confettiMap(result.colours,result.cols,result.rows,grid,kitColours,project);
          if (map.work.total.drills) return showMap(out,image,result,map,layout);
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
