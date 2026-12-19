import { api } from './api.js';
import { norm } from './core/match.js';
import { canLink, canConfirmOtherOrder, refreshCounts } from './core/order-match.js';

export async function chooseExisting(state,kit,paint,h,statusOf,toast) {
  const preview=state.importPreview;
  const used=new Map(preview.kits.filter(k=>k.duplicate && !k.extraOrder).map(k=>[k.duplicateId,k]));
  const rows=(await api('/projects')).filter(r=>!r.shop || r.shop===kit.shop);
  if (state.importPreview!==preview) return;
  function reason(r) {
    if (canConfirmOtherOrder(r,kit)) return '';
    const taken=used.get(r.id);
    if (taken) return `Already logged on ${taken.orderRef}${taken.qty>1?' · Copy '+taken.copy+' of '+taken.qty:''}`;
    if (canLink(r,kit)) return '';
    return 'Already linked or a different order. Check the kit and copy.';
  }
  const score=r=>(r.dac_handle && r.dac_handle===kit.handle?8:0)+(r.artist && r.artist===kit.artist?4:0)+
    (kit.title.toLowerCase().includes(r.title.toLowerCase())?2:0)+(r.shape===kit.shape?1:0)-(reason(r)?1:0);
  rows.sort((a,b)=>score(b)-score(a));
  const host=document.createElement('div');
  host.innerHTML=`<div class="sheet-backdrop"></div>
    <div class="sheet" role="dialog" aria-label="Match existing painting">
      <div class="pad" style="padding-block:18px 10px">
        <h2>Match existing painting</h2>
        <p>${h(kit.orderRef)} · ${h(kit.title)}${kit.qty>1?' · Copy '+kit.copy+' of '+kit.qty:''}</p>
        <p>Choose the same physical painting. Its details and history stay as saved.</p>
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
    const search=v=>String(v||'').toLowerCase().replace(/[‘’']/g,'').trim();
    const q=search(input.value);
    const hits=rows.filter(r=>q ? [r.title,r.artist,r.order_ref].some(v=>search(v).includes(q))
      : !reason(r) || (r.dac_handle && r.dac_handle===kit.handle) || norm(r.title)===norm(kit.title));
    options.innerHTML=hits.map(r=>{
      const blocked=reason(r);
      const note=blocked || (canConfirmOtherOrder(r,kit)?'Different order · Confirm same painting':'');
      return `<button class="checkrow" ${blocked?'disabled':`data-match-id="${r.id}"`}>
      ${r.cover?`<img width="48" height="48" loading="lazy" alt="" style="object-fit:contain" src="/covers/${h(encodeURIComponent(r.cover))}">`:''}
      <span style="min-width:0;text-align:left;overflow-wrap:anywhere"><strong>${h(r.title)}</strong><br>
        ${h([r.artist,r.shape,statusOf(r.status).label,r.date_completed,r.order_ref,r.location].filter(Boolean).join(' · '))}
        ${note?`<br><strong>${h(note)}</strong>`:''}</span>
      </button>`;
    }).join('') || '<p>No paintings found for this shop. Try a title, artist or order number.</p>';
    for (const b of options.querySelectorAll('[data-match-id]')) b.onclick=async()=>{
      const selected=rows.find(r=>r.id===Number(b.dataset.matchId));
      const keepOrder=canConfirmOtherOrder(selected,kit) ? selected.order_ref : null;
      const message=keepOrder
        ? `Is “${kit.title}” on ${kit.orderRef} the same physical painting as “${selected.title}” on ${keepOrder}?\n\nKeep ${keepOrder}, its price and dates. Mark ${kit.orderRef} as logged for this painting. Cancel if you bought another copy.`
        : `Match “${kit.title}” to “${selected.title}” (${statusOf(selected.status).label})? No new painting will be added.`;
      if (!confirm(message)) return;
      b.disabled=true;
      try {
        const row=await api('/import/link',{method:'POST',body:JSON.stringify({id:selected.id,kit,keepOrder})});
        if(state.importPreview!==preview) return;
        Object.assign(kit,{duplicate:true,duplicateId:row.id,loggedTitle:row.title,loggedStatus:row.status,
          extraOrder:!!keepOrder,savedOrder:keepOrder});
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

export async function undoExtraOrder(state,key,paint,toast) {
  const preview=state.importPreview;
  const kit=preview.kits.find(k=>k.key===key && k.extraOrder);
  if (!kit || !confirm(`Return “${kit.title}” on ${kit.orderRef} to New? The saved painting and its original order stay in your logbook.`)) return;
  try {
    await api('/import/unlink-extra',{method:'POST',body:JSON.stringify({id:kit.duplicateId,key})});
    if (state.importPreview!==preview) return;
    Object.assign(kit,{duplicate:false,duplicateId:null,extraOrder:false,reviewMatch:true});
    state.importSel.delete(key);
    refreshCounts(preview);
    state.importTab='new';
    paint();
    toast('Match removed. The order is unchecked.');
  } catch(e) {toast(e.message);}
}
