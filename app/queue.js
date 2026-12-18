import {api} from './api.js';
import {schedule,available} from './core/queue.js';
import {applyStatus} from './core/status.js';

export async function showQueue(root,bar,h,today,refresh,toast) {
  const [list,projects,estimates,challenges]=await Promise.all(['/queue','/projects','/pace','/challenges'].map(path=>api(path)));
  const choices=projects.filter(p=>available(p) && !list.some(x=>x.id===p.id));
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div><div class="scroll pad stack" style="padding-block:16px 32px">
    <div class="panel pad-in"><div class="tool-fields">
    <label>Hours per week<input id="queue-week" type="number" min="0.1" max="168" step="any" value="${h(localStorage.getItem('weekly'))}"></label>
    <label>Next project<select id="queue-kit" ${choices.length?'':'disabled'}>${choices.map(p=>`<option value="${p.id}">${h(p.title)}</option>`).join('')}</select></label></div>
    <button class="btn primary" id="queue-add" ${choices.length?'':'disabled'}>Add to queue</button>
    <p>Only “Received, not started” paintings can be queued. Starting one removes it from the queue.</p>
    <p>One kit at a time, rounded up to whole days. Missing pace or budget leaves later dates unknown. Plans don’t count towards challenges.</p></div>
    <div id="queue-rows" class="stack"></div>
  </div></div>`;
  const week=document.getElementById('queue-week'), box=document.getElementById('queue-rows');
  let busy=false;
  async function write(items) {
    if (busy) return;
    busy=true;
    try {
      await api('/queue',{method:'PUT',body:JSON.stringify({items})});
      await refresh();
    } catch(e) { busy=false; toast(e.message); }
  }
  const move=(from,to)=>{
    if (!list[from] || !list[to] || from===to) return;
    const changed=list.slice();
    changed.splice(to,0,changed.splice(from,1)[0]);
    write(changed);
  };
  function paint() {
    const rows=schedule(list,projects,estimates,+week.value,today);
    box.innerHTML=rows.map((r,i)=>{
      const targets=challenges.filter(c=>c.sections.eligible.includes(r.id) || c.sections.going.includes(r.id));
      return `<div class="panel pad-in" data-place="${i}" draggable="true">
        <button data-go="#/p/${r.id}"><strong>${i+1}. ${h(r.project?.title)}</strong></button>
        <p>${r.unavailable?'Unavailable · skipped':r.end?`${Math.ceil(r.hours)} hours · ${r.start} to ${r.end}${r.late?' · After target':''}`:'Finish date unknown'}</p>
        ${targets.map(t=>`<p>${h(t.name)} ${t.to?'· '+h(t.to):''} ${t.to && r.end>t.to?'· After challenge':''}</p>`).join('')}
        <div class="tool-fields">${['earliest','deadline'].map(k=>`<label>${k==='earliest'?'Earliest start':'Finish by'}
          <input type="date" data-plan="${k}" value="${h(r[k])}"></label>`).join('')}</div>
        <div class="tool-actions">
          <button class="btn ghost" data-step="-1" ${i?'':'disabled'}>Move up</button>
          <button class="btn ghost" data-step="1" ${i===rows.length-1?'disabled':''}>Move down</button>
          <button class="btn ghost" data-step="0">Remove</button>
          ${!r.unavailable?'<button class="btn primary" data-start-kit>Start now</button>':''}
        </div></div>`;
    }).join('')||'<p>Your queue is empty.</p>';
    let dragged=null;
    for (const el of box.querySelectorAll('[data-place]')) {
      const i=+el.dataset.place;
      el.ondragstart=e=>{dragged=i;e.dataTransfer.setData('text/plain',String(i));};
      el.ondragover=e=>e.preventDefault();
      el.ondrop=e=>{e.preventDefault();if(dragged!=null)move(dragged,i);};
      el.ondragend=()=>{dragged=null;};
      for (const b of el.querySelectorAll('[data-step]')) b.onclick=()=>+b.dataset.step ?
        move(i,i+Number(b.dataset.step)) : write(list.filter((_,j)=>i!==j));
      for (const d of el.querySelectorAll('[data-plan]')) d.onchange=()=>
        write(list.map((x,j)=>j===i?{...x,[d.dataset.plan]:d.value}:x));
      const start=el.querySelector('[data-start-kit]');
      if (start) start.onclick=async()=>{
        if (!confirm('Mark this painting Started today?')) return;
        await api('/projects/'+rows[i].id,{method:'PATCH',body:JSON.stringify(applyStatus(rows[i].project,'started',today))});
        refresh();
      };
    }
  }
  document.getElementById('queue-add').onclick=()=>write([...list,{id:+document.getElementById('queue-kit').value}]);
  week.oninput=()=>{localStorage.setItem('weekly',+week.value>0 && +week.value<=168?week.value:'');paint();};
  paint();
}
