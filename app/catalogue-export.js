import { catalogueFile, selection, exportFields } from './core/catalogue-export.js';

async function thumbnail(name) {
  try {
    const response=await fetch('/covers/'+encodeURIComponent(name));
    const bitmap=await createImageBitmap(await response.blob());
    const scale=Math.min(1,256/Math.max(bitmap.width,bitmap.height));
    const c=document.createElement('canvas');
    c.width=Math.max(1,Math.round(scale*bitmap.width));
    c.height=Math.max(1,Math.round(scale*bitmap.height));
    const ctx=c.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
    ctx.drawImage(bitmap,0,0,c.width,c.height);
    bitmap.close();
    return c.toDataURL('image/jpeg',0.76);
  } catch { return ''; }
}

export function exportPage(root,bar,projects,filtered,toast) {
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div>
    <div class="scroll pad stack" style="padding-block:16px 32px">
    <div class="panel pad-in" id="export-options">
      <div class="tool-fields">
        <label>Selection<select id="export-set"><option value="">Choose paintings…</option><option value="wishlist">Wishlist</option>
        <option value="owned">Owned</option><option value="completed">Completed</option>
        <option value="filtered">Current logbook filters</option></select></label>
        <label>Format<select id="export-format"><option value="list">List</option><option value="gallery">Gallery with covers</option></select></label>
        <label>File (up to 40 paintings)<select id="export-part"></select></label>
      </div>
      <p>Includes titles and the fields you tick. Gallery includes cached covers, including personal covers.</p>
      <div class="tool-actions">${exportFields.map((k,i)=>`<label><input type="checkbox" data-field="${k}" ${i<3?'checked':''}> ${k}</label>`).join('')}</div>
    </div>
    <div class="tool-actions"><button class="btn ghost" id="export-generate">Preview HTML</button>
      <button class="btn ghost" id="export-cancel" hidden>Cancel</button>
      <button class="btn primary" id="export-share" disabled>Share this file</button></div>
    <div id="export-progress" aria-live="polite"></div>
    <iframe sandbox="" title="Catalogue preview" id="export-frame" style="width:100%;height:65vh;flex:none;border:0" hidden></iframe>
    </div></div>`;
  const get=id=>document.getElementById('export-'+id);
  const frame=get('frame'), part=get('part'), share=get('share'), cancel=get('cancel'), make=get('generate');
  let task,rows,file;
  function reset(relist=false) {
    task?.abort();
    file=null;
    frame.hidden=true;
    frame.srcdoc='';
    share.disabled=true;
    cancel.hidden=true;
    if (relist) {
      rows=selection(projects,get('set').value,filtered);
      part.innerHTML=Array.from({length:Math.ceil(rows.length/40)},(_,i)=>
        `<option value="${i}">${i*40+1}–${Math.min(rows.length,(i+1)*40)} of ${rows.length}</option>`).join('');
    }
    make.disabled=!rows.length;
    get('progress').textContent=!get('set').value?'Choose a selection to preview.':rows.length?'':'No paintings in this selection.';
  }
  get('options').onchange=e=>reset(e.target===get('set'));
  cancel.onclick=()=>reset();
  make.onclick=async()=>{
    reset();
    const run=task=new AbortController();
    make.disabled=true;cancel.hidden=false;
    const start=Number(part.value)*40;
    const selected=rows.slice(start,start+40);
    const fields=[...root.querySelectorAll('[data-field]')].filter(b=>b.checked).map(b=>b.dataset.field);
    try {
      const html=await catalogueFile(selected,fields,get('format').value==='gallery',thumbnail,i=>{
        if (!frame.isConnected) run.abort();
        else get('progress').textContent=`Preparing ${i} of ${selected.length}…`;
      },run.signal);
      if (run.signal.aborted || !frame.isConnected) return;
      const blob=new Blob([html],{type:'text/html'});
      if (blob.size>8*1024*1024) throw new Error('File too large. Try list format or fewer fields.');
      file=blob;frame.srcdoc=html;frame.hidden=false;
      share.disabled=false;get('progress').textContent='Check the preview before sharing. Included fields: '+['title',...fields,...(get('format').value==='gallery'?['cover photos']:[])].join(', ')+'.';
    } catch (e) { if (!run.signal.aborted) toast(e.message); }
    finally { if (task===run) {cancel.hidden=true;make.disabled=false;} }
  };
  share.onclick=()=>{
    if (!file) return;
    const reader=new FileReader(), ready=file;
    reader.onload=()=>{
      if (file!==ready || !frame.isConnected) return;
      if (!window.LogbookNative?.shareRecap?.('html',reader.result.split(',')[1])) {
        const a=document.createElement('a');
        a.href=URL.createObjectURL(ready);a.download='dazzle-catalogue.html';a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }
    };
    reader.readAsDataURL(ready);
  };
  if (filtered.size<projects.length) get("set").value="filtered";
  reset(true);
}
