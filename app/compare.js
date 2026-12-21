import {compare} from './core/canvas-compare.js';
import {api} from './api.js';

export async function comparePage(root,bar,h,projectId,sized) {
  const projects=await api('/projects');
  const selected=projects.filter(p=>p.id===projectId).map(project=>({project}));
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div><div class="scroll pad stack" style="padding-block:16px 32px">
    <div id="size-board" class="size-board"></div>
    <label>Search logbook and cached shops<input class="fld" id="size-query" type="search"></label>
    <div id="size-options" class="stack"></div>
    </div></div>`;
  const board=document.getElementById('size-board'), query=document.getElementById('size-query');
  const options=document.getElementById('size-options');
  const fmt=n=>Number(n.toPrecision(4));
  function canvas(s,rotated,i) {
    if (!s) return '<p>Size unavailable</p>';
    // All frames share a square stage. Turn the whole frame about its lower
    // left corner so the artwork turns too, including on square paintings.
    const width=100*(rotated?s.height:s.width)/s.side;
    const height=100*(rotated?s.width:s.height)/s.side;
    return `<div class="size-stage" role="img" aria-label="${fmt(s.width)} by ${fmt(s.height)} centimetres">
      <div class="size-canvas${rotated?' rotated':''}" style="width:${width}%;height:${height}%">
        <img data-art="${i}" alt="" referrerpolicy="no-referrer">
      </div>
    </div>`;
  }
  function showArt(img, p) {
    // Use the same shop fallback as the painting page if the cover is missing.
    const fromShop=async()=>{
      img.onerror=()=>img.remove();
      let url=p.image;
      if (!url && p.shop && p.dac_handle) {
        try {
          const row=await api(`/catalogue/product?shop=${encodeURIComponent(p.shop)}&handle=${encodeURIComponent(p.dac_handle)}`);
          url=row?.image;
        } catch { /* Keep the scaled outline offline. */ }
      }
      if (url) img.src=sized(url,600);
      else img.remove();
    };
    if (!p.cover) return fromShop();
    img.onerror=fromShop;
    img.src='/covers/'+encodeURIComponent(p.cover);
  }
  function paint() {
    const sizes=compare(selected);
    board.innerHTML=selected.map(({project:p,rotated},i)=>{
      const s=sizes[i];
      return `<div class="panel pad-in">
        ${canvas(s,rotated,i)}
        <strong>${h(p.title)}${p.shape ? ' · '+h(p.shape) : ''}</strong>
        ${s?`<p>${fmt(s.width)} × ${fmt(s.height)} cm${rotated?' (rotated)':''}<br>
          ${fmt(s.ratio)}× first known area<br>${s.drills?`${s.estimated?'≈ ':''}${Number(s.drills).toLocaleString()} drills`:'Drill count unknown'}</p>
          <button class="chip" data-rotate="${i}">Rotate</button>`:''}
        <button class="chip" data-unpick="${i}">Remove</button>
      </div>`;
    }).join('');
    for (const img of board.querySelectorAll('[data-art]')) showArt(img,selected[img.dataset.art].project);
    for (const b of board.querySelectorAll('[data-rotate]')) b.onclick=()=>{
      const entry=selected[b.dataset.rotate];
      entry.rotated=!entry.rotated;
      paint();
    };
    for (const b of board.querySelectorAll('[data-unpick]')) b.onclick=()=>{
      selected.splice(Number(b.dataset.unpick),1);paint();
    };
    search();
  }
  function available(p) {
    return !selected.some(({project:q})=>{
      if (projects.includes(p) && projects.includes(q)) return p.id===q.id;
      const handle=p.handle || p.dac_handle;
      return handle && handle===(q.handle || q.dac_handle) && p.shop===q.shop &&
        p.shape===q.shape && p.width_in===q.width_in && p.height_in===q.height_in;
    });
  }
  let revision=0;
  async function search() {
    const rev=++revision;
    if (selected.length===4) { options.innerHTML='';return; }
    const term=query.value.trim().toLowerCase();
    const local=projects.filter(p=>available(p) && p.title.toLowerCase().includes(term)).slice(0,30);
    const listings=term ? await api('/catalogue/search?q='+encodeURIComponent(term)+'&limit=20') : [];
    if (rev!==revision) return;
    const choices=[...local,...listings.filter(available)];
    options.innerHTML=choices.map((p,i)=>`<button class="panel pad-in" data-compare="${i}">
      ${h(p.title)}${p.shape ? ' · '+h(p.shape) : ''} · ${i<local.length?'Logbook':h(p.shop)} · ${p.width_in && p.height_in?
        fmt(p.width_in*2.54)+' × '+fmt(p.height_in*2.54)+' cm':'Size unknown'}</button>`).join('')||'<p>No matches</p>';
    for (const b of options.querySelectorAll('[data-compare]')) b.onclick=()=>{
      const project=choices[b.dataset.compare];
      if (selected.length>=4 || !available(project)) return;
      selected.push({project});
      paint();
      board.lastElementChild?.scrollIntoView({block:'nearest'});
    };
  }
  query.oninput=search;
  paint();
}
