import { api } from './api.js';
import { identity, compatible } from './core/spares.js';
import { drillMatches } from './core/drills.js';

export async function inventory(root,projectId,topbar,h,toast,render,index) {
  const [state,projects] = await Promise.all([api('/spares'),api('/projects')]);
  const project = projects.find(p=>p.id===projectId);
  const legend = project ? await api('/projects/'+projectId+'/legend') : null;
  const get = id=>document.getElementById(id);
  const describe = r => h([r.code,r.system,r.shape,r.finish,r.quantity==null?'Quantity unknown':r.quantity+' '+r.unit,
    r.location,projects.find(p=>p.id===r.project_id)?.title].filter(Boolean).join(' · '));
  root.innerHTML = `<div class="screen reading">
    <div class="topbar">${topbar('Spare drills',{back:project?'#/p/'+project.id:'#/settings',sub:true})}</div>
    <div class="scroll pad stack" style="padding-block:16px 32px">
      <details class="panel pad-in" id="stock-entry" ${project?'open':''}>
        <summary>Add or edit stock and shortages</summary>
        <div class="tool-fields">
          <label>Record<select id="kind"><option value="stock">Spare stock</option><option value="need">Shortage</option></select></label>
          <label>Kit or source<select id="project_id"><option value="">No source</option>
            ${projects.map(p=>`<option value="${p.id}" ${p.id===projectId?'selected':''}>${h(p.title)}</option>`).join('')}</select></label>
          <label>Code<input id="code" list="codes" maxlength="60"></label>
          <datalist id="codes">${(legend?.colours||[]).map(c=>`<option value="${h(c.code)}"></option>`).join('')}</datalist>
          <label>Code system<input id="system" placeholder="e.g. DMC"></label>
          <label>Shape<select id="shape-stock"><option>Unknown</option><option>Round</option><option>Square</option></select></label>
          <label>Finish<input id="finish" placeholder="e.g. Standard"></label>
          <label>Quantity<input id="quantity" type="number" min="1" inputmode="numeric"></label>
          <label>Unit<select id="unit"><option value="drills">Drills</option><option value="bags">Bags</option><option value="unknown">Unknown</option></select></label>
          <label>Container<input id="container"></label>
        </div>
        <button class="btn primary" id="stock-save">Save entry</button>
      </details>
      <input class="fld" id="stock-search" placeholder="Search by code or container">
      <div id="stock-list" class="stack"></div>
      <button class="btn ghost" data-go="#/colours">Search other kits for possible sources</button>
      <p>Kit contents are separate from stock. Enter leftovers by hand. Check quantities before using stock. Bags and drills are separate units.</p>
    </div></div>`;
  let editing, busy=false;
  const fields = {kind:'kind',code:'code',system:'system',shape:'shape-stock',finish:'finish',quantity:'quantity',
    unit:'unit',location:'container',project_id:'project_id'};
  const colour = legend?.colours[index];
  const shape = colour?.shape || project?.shape || legend?.shape;
  get('shape-stock').value=['Round','Square'].find(v=>v.toLowerCase()===shape?.toLowerCase()) || 'Unknown';
  if (colour) {
    for (const key of ['code','system','finish']) get(key).value=colour[key] || '';
    get('stock-search').value=colour.code;
  }
  async function change(op) {
    if (busy) return;
    busy=true;
    try {
      await api('/spares',{method:'POST',body:JSON.stringify({...op,revision:state.revision})});
      await render();
    } catch(e) { toast(e.message); busy=false; }
  }
  get('stock-save').onclick = ()=>{
    const row=Object.fromEntries(Object.entries(fields).map(([k,id])=>[k,get(id).value]));
    row.project_id=Number(row.project_id)||null;
    change({action:editing?'set':'add',id:editing,row});
  };
  function paint() {
    const q=get('stock-search').value.trim();
    const rows=state.rows;
    const list=get('stock-list');
    list.innerHTML = ['need','stock'].map(kind=>`<h3>${kind==='stock'?'Spare stock':'Open shortages'}</h3>`+
      rows.map((r,i)=>{
        if (r.kind!==kind || (q && !drillMatches(q,r.code,r.location) && !r.location.toLowerCase().includes(q.toLowerCase()))) return '';
        const matches=rows.filter(s=>s.kind==='stock' && compatible(r,s) && s.quantity>0);
        return `<div class="panel pad-in"><strong>${describe(r)}</strong>
          ${identity(r)?'':'<p>Compatibility unknown. Check system, shape and finish.</p>'}
          ${kind==='need' ? matches.length && r.quantity ? `<p>Exact matches</p>
            <div class="tool-fields"><select aria-label="Stock" id="from-${i}">${matches.map(s=>`<option value="${h(s.id)}">${describe(s)}</option>`).join('')}</select>
            <input aria-label="Quantity to use" type="number" min="1" id="use-${i}" value="1"></div>
            <button class="btn primary" data-use="${i}">Use stock</button>` : '<p>No exact stock with known quantities to use.</p>' : ''}
          <div class="tool-actions"><button class="btn ghost" data-adjust="${i}">Edit</button>
          <button class="btn ghost" data-remove="${i}">${kind==='need'?'Resolve separately':'Remove'}</button></div></div>`;
      }).join('')).join('');
    list.onclick = e=>{
      const b=e.target.closest('button');
      if (!b) return;
      const {adjust,remove,use}=b.dataset;
      const r=rows[adjust??remove??use];
      if (adjust!=null) {
        editing=r.id;
        for (const [k,id] of Object.entries(fields)) get(id).value=r[k]??'';
        get('kind').disabled=true;
        get('stock-entry').open=true;
        get('stock-entry').scrollIntoView();
      } else if (remove!=null && confirm('Remove this entry without changing any other quantities?'))
        change({action:'remove',id:r.id});
      else if (use!=null && confirm('Deduct this quantity from both the stock and shortage?'))
        change({action:'use',id:r.id,stock:get('from-'+use).value,quantity:get('use-'+use).value});
    };
  }
  get('stock-search').oninput=paint;
  paint();
}
