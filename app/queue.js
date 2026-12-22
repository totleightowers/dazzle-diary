import {api} from './api.js';
import {available} from './core/queue.js';

export async function showQueue(root,bar,{h,thumb,svg,drillFacts,sizeText,today,dateText},refresh,toast,side) {
  const [list,projects,challenges]=await Promise.all([api('/queue'),
    side?.projects ?? api('/projects?light=1'), side?.challenges ?? api('/challenges')]);
  const queued=new Set(list.map(item=>item.id));
  // Use the Challenges screen's result, including manual picks and stash-wide rankings.
  const day=today(), matches=new Map();
  for (const c of challenges) {
    const note=c.complete?'Complete':c.to && c.to<day?'Ended':c.from>day?'From '+dateText(c.from):'';
    const label=note?c.name+' · '+note:c.name;
    for (const id of c.sections.eligible) {
      if (!queued.has(id)) continue;
      if (!matches.has(id)) matches.set(id,[]);
      matches.get(id).push(label);
    }
  }
  const choices=projects.filter(p=>available(p) && !queued.has(p.id))
    .sort((a,b)=>(a.title||'').localeCompare(b.title||''));
  const byId=new Map(projects.map(p=>[p.id,p]));
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div><div class="scroll pad stack" style="padding-block:16px 32px">
    ${choices.length?`<div class="queue-add">
      <select class="fld" id="queue-kit" aria-label="Choose a painting">
        <option value="">Choose a kit</option>
        ${choices.map(p=>`<option value="${p.id}">${h(p.title)}${p.status==='notReceived'?' · Not received':''}${p.artist?' · '+h(p.artist):''}</option>`).join('')}
      </select>
      <button class="btn primary" id="queue-add" disabled>Add to queue</button>
    </div>`:''}
    <div id="queue-rows">
      ${list.map(({id},i)=>{
        const p=byId.get(id), names=matches.get(id);
        if (!p) return '';
        const step=(n,label,icon,disabled=false)=>`<button class="iconbtn" data-step="${n}"
          aria-label="${h(label)}" title="${h(label)}" ${disabled?'disabled':''}>${svg(icon)}</button>`;
        return `<div class="panel queue-row" data-place="${i}" draggable="true">
          <button class="queue-open" data-go="#/p/${p.id}">
            <span class="tnum">${i+1}</span>${thumb(p)}
            <span><strong>${h(p.title)}</strong>${p.artist?`<small>${h(p.artist)}</small>`:''}
              <small class="queue-facts tnum">${p.status==='notReceived'?'<span>Not received</span>':''}${drillFacts(p)}${p.width_in && p.height_in ? `<span>${h(sizeText(p))}</span>` : ''}</small>
              ${names?`<small class="queue-challenges">Eligible for ${names.map(name=>`<span class="tag">${h(name)}</span>`).join(' ')}</small>`:''}
            </span>
          </button>
          <div class="queue-actions">
            ${step(-1,`Move ${p.title} up`,'chev',i===0)}
            ${step(1,`Move ${p.title} down`,'chev',i===list.length-1)}
            ${step(0,`Remove ${p.title} from queue`,'close')}
          </div>
        </div>`;
      }).join('')||'<p>Your queue is empty. Add a kit marked “Not received” or “Received, not started”.</p>'}
    </div>
  </div></div>`;
  const container=root.querySelector('#queue-rows');
  const rows=Array.from(container.querySelectorAll('[data-place]'));
  // A move changes only order. Keep images, badges, scroll position and the
  // other pane intact. Membership changes also affect the kit picker.
  function place(from,to) {
    const row=rows[from];
    container.insertBefore(row, rows[from<to ? to+1 : to] || null);
    rows.splice(to,0,rows.splice(from,1)[0]);
    for (let i=Math.min(from,to); i<=Math.max(from,to); i++) {
      const el=rows[i];
      el.dataset.place=i;
      el.querySelector('.tnum').textContent=i+1;
      el.querySelector('[data-step="-1"]').disabled=i===0;
      el.querySelector('[data-step="1"]').disabled=i===rows.length-1;
    }
  }

  let busy=false;
  async function write(items,from,to) {
    if (busy) return;
    busy=true;
    try {
      const saved=await api('/queue',{method:'PUT',body:JSON.stringify({items})});
      if (root.querySelector('#queue-rows')!==container) return;
      // Storage can prune a painting that has since started or left the stash.
      if (from==null || saved.length!==items.length || saved.some((x,i)=>x.id!==items[i].id)) {
        await refresh();
        return;
      }
      list.splice(0,list.length,...saved);
      place(from,to);
    } catch(e) { toast(e.message); }
    finally { busy=false; }
  }
  const move=(from,to)=>{
    if (!list[from] || !list[to] || from===to) return;
    const changed=list.slice();
    changed.splice(to,0,changed.splice(from,1)[0]);
    return write(changed,from,to);
  };
  let dragged=null;
  for (const el of rows) {
    el.ondragstart=e=>{dragged=+el.dataset.place;e.dataTransfer.setData('text/plain',String(dragged));};
    el.ondragover=e=>e.preventDefault();
    el.ondrop=e=>{e.preventDefault();if(dragged!=null)return move(dragged,+el.dataset.place);};
    el.ondragend=()=>{dragged=null;};
    for (const b of el.querySelectorAll('[data-step]')) b.onclick=()=>{
      const i=+el.dataset.place, step=+b.dataset.step;
      return step ? move(i,i+step) : write(list.filter((_,j)=>i!==j));
    };
  }
  const kit=document.getElementById('queue-kit'), add=document.getElementById('queue-add');
  if (kit) {
    kit.onchange=()=>{add.disabled=!kit.value;};
    add.onclick=()=>write([...list,{id:+kit.value}]);
  }
}
