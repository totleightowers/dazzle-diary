import { api } from './api.js';
import { canLink, refreshCounts } from './core/order-match.js';

export async function chooseExisting(state,kit,paint,h,statusOf,toast) {
  const preview=state.importPreview;
  const used=new Set(preview.kits.map(k=>k.duplicateId));
  const rows=(await api('/projects')).filter(r=>!used.has(r.id) && canLink(r,kit));
  if (state.importPreview!==preview) return;
  const score=r=>(r.dac_handle===kit.handle?8:0)+(r.artist && r.artist===kit.artist?4:0)+
    (kit.title.toLowerCase().includes(r.title.toLowerCase())?2:0)+(r.shape===kit.shape?1:0);
  rows.sort((a,b)=>score(b)-score(a));
  const host=document.createElement('div');
  host.innerHTML=`<div class="sheet-backdrop"></div>
    <div class="sheet" role="dialog" aria-label="Match existing painting">
      <div class="pad" style="padding-block:18px 10px">
        <h2>Match existing painting</h2>
        <p>${h(kit.orderRef)} · ${h(kit.title)}${kit.qty>1?' · Copy '+kit.copy+' of '+kit.qty:''}</p>
        <p>Pick the copy you already logged. Its name, dates, price, photos and progress stay as they are.</p>
        <input id="match-query" class="fld" type="search" placeholder="Search your logbook" aria-label="Search your logbook">
      </div>
      <div class="scroll pad stack" id="match-options"></div>
      <button class="btn ghost" id="match-close">Cancel</button>
    </div>`;
  document.body.appendChild(host);
  const input=document.getElementById('match-query'), options=document.getElementById('match-options');
  const close=()=>{ host.remove(); window.removeEventListener('hashchange',close); };
  window.addEventListener('hashchange',close);
  document.getElementById('match-close').onclick=close;
  host.querySelector('.sheet-backdrop').onclick=close;
  host.onkeydown=e=>{if(e.key==='Escape') close();};
  function show(){
    const q=input.value.trim().toLowerCase();
    const hits=rows.filter(r=>[r.title,r.artist,r.order_ref].some(v=>String(v||'').toLowerCase().includes(q)));
    options.innerHTML=hits.map(r=>`<button class="checkrow" data-match-id="${r.id}">
      ${r.cover?`<img width="48" height="48" loading="lazy" alt="" style="object-fit:contain" src="/covers/${h(encodeURIComponent(r.cover))}">`:''}
      <span style="min-width:0;text-align:left;overflow-wrap:anywhere"><strong>${h(r.title)}</strong><br>
        ${h([r.artist,r.shape,statusOf(r.status).label,r.date_completed,r.order_ref,r.location].filter(Boolean).join(' · '))}</span>
      </button>`).join('') || '<p>No available copies in this shop. Check the name or order reference.</p>';
    for (const b of options.querySelectorAll('[data-match-id]')) b.onclick=async()=>{
      const selected=rows.find(r=>r.id===Number(b.dataset.matchId));
      if (!confirm(`Match “${kit.title}” to “${selected.title}” (${statusOf(selected.status).label})? No new painting will be added.`)) return;
      b.disabled=true;
      try {
        const row=await api('/import/link',{method:'POST',body:JSON.stringify({id:selected.id,kit})});
        if(state.importPreview!==preview) return;
        Object.assign(kit,{duplicate:true,duplicateId:row.id,loggedTitle:row.title,loggedStatus:row.status});
        state.importSel.delete(kit.key);
        refreshCounts(preview);
        if (!preview.summary.newKits) state.importTab='dupe';
        close();
        paint();
        toast('Matched to '+row.title);
      } catch(e) {toast(e.message);b.disabled=false;}
    };
  }
  input.oninput=show;
  show();
}
