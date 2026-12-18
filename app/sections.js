import { api } from './api.js';
import { makeGrid, geometry, gridProgress } from './core/progress-grid.js';

export function wireSections(p, render, toast, drafts={}, flush=()=>true) {
  const box = document.getElementById('sections');
  if (!box) return;
  const get = id => document.getElementById(id);
  const button = (id, label) => `<button id="${id}" class="btn ghost">${label}</button>`;
  let grid = drafts.sections?.grid ?? p.grid, undo = drafts.sections?.undo || [], busy = false;
  const cancel=()=>{ delete drafts.sections; render(); };
  async function save(change) {
    if (busy || !await flush()) return;
    const value=change.grid ? gridProgress(change.grid) : change.progress;
    if (p.status==='completed' && value<100 && value!==p.progress) {
      if (!confirm('Reopen this painting as Started and clear its completion date?')) return;
      Object.assign(change,{status:'started',date_completed:null});
    }
    busy = true;
    try {
      await api('/projects/' + p.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change) });
      delete drafts.sections;
      await render();
    } catch (e) { toast(e.message); busy = false; }
  }
  function setup() {
    const input = (id, label, value) => `<label>${label}<input type="number" inputmode="decimal"
      id="${id}" value="${Number(value) || ''}" min="0" step="any"></label>`;
    const cm = n => Math.round(n * 254) / 100;
    box.innerHTML = `<h3>Map your work</h3>
      <p>Mark the work already done (${Number(p.progress) || 0}%) before saving. Use the width and height as you face the canvas.</p>
      <label>Units <select id="units"><option value="cm">cm</option><option value="in">inches</option></select></label>
      <div class="tool-fields">${input('gw','Canvas width',cm(p.width_in))}${input('gh','Canvas height',cm(p.height_in))}
      ${input('gx','Section width',10)}${input('gy','Section height',10)}</div>
      <label><input type="checkbox" id="rows-only"> Full-width rows</label>
      <div class="tool-actions">${button('preview-grid','Preview sections')}${button('cancel-grid','Cancel')}</div>`;
    const keys=['gw','gh','gx','gy','units'];
    const remember=()=>{
      drafts.sections={setup:keys.map(id=>get(id).value),rows:get('rows-only').checked};
    };
    if (drafts.sections?.setup) {
      keys.forEach((id,i)=>get(id).value=drafts.sections.setup[i]);
      get('rows-only').checked=drafts.sections.rows;
    }
    for (const id of keys) get(id).oninput=remember;
    get('rows-only').onchange=remember;
    get('units').onchange = () => {
      for (const id of ['gw','gh','gx','gy']) {
        const field = get(id);
        if (field.value) field.value = +(field.value * (get('units').value === 'in' ? 1/2.54 : 2.54)).toFixed(6);
      }
      remember();
    };
    get('cancel-grid').onclick = cancel;
    get('preview-grid').onclick = () => {
      try {
        grid = makeGrid(get('gw').value, get('gh').value, get('rows-only').checked ? null : get('gx').value,
          get('gy').value, get('units').value || 'cm');
        drafts.sections={grid,undo};
        draw();
      } catch (e) { toast(e.message); }
    };
  }
  function draw() {
    const { cols, widths, heights } = geometry(grid);
    const tracks = spans => spans.map(n => `minmax(44px,${n}fr)`).join(' ');
    box.innerHTML = `<h3>Sections · <span id="grid-total" aria-live="polite"></span></h3>
      <p>Choose a mark and tap sections. Blank excludes an area from the estimate.</p>
      <label>Mark <select id="mark"><option value="100">100%</option><option>75</option><option>50</option>
        <option>25</option><option>0</option><option value="blank">Blank</option></select></label>
      <div class="section-scroll"><div class="section-map" style="grid-template-columns:${tracks(widths)};
        grid-template-rows:${tracks(heights)};aspect-ratio:${grid.width}/${grid.height}">
        ${grid.cells.map((_,i) => `<button data-section="${i}"></button>`).join('')}</div></div>
      <div class="tool-actions"><button class="btn primary" id="save-grid">Save sections</button>
        ${button('undo-grid','Undo')}${button('reset-grid','Reset')}${button('cancel-grid','Cancel')}</div>
      ${p.grid ? `<div class="tool-actions">${button('slider','Switch to percentage')}
        ${button('original','Restore original ' + (Number(grid.previous) || 0) + '%')}</div>` : button('resize-grid','Change dimensions')}`;
    const map = box.querySelector('.section-map');
    if (p.cover) map.style.backgroundImage = 'url("/covers/' + encodeURIComponent(p.cover) + '")';
    const buttons = [...map.querySelectorAll('button')];
    function paint() {
      buttons.forEach((b,i) => {
        const v = grid.cells[i];
        b.textContent = v === null ? '–' : v + '%';
        b.setAttribute('aria-label', `Row ${1+Math.floor(i/cols)}, column ${1+i%cols}, ${v === null ? 'blank' : v+'%'}`);
        b.dataset.fill = v === null ? 'blank' : v;
      });
      get('undo-grid').disabled = !undo.length;
      if (grid!==p.grid) {
        drafts.sections={grid,undo};
        get('save-grid').textContent='Save changes';
      }
      try { get('grid-total').textContent = gridProgress(grid) + '% estimated'; }
      catch (e) { get('grid-total').textContent = e.message; }
    }
    function change(cells) {
      undo.push(grid.cells);
      if (undo.length > 50) undo.shift();
      grid = { ...grid, cells };
      paint();
    }
    buttons.forEach((b,i) => b.onclick = () => {
      const cells = grid.cells.slice(), mark = get('mark').value || '100';
      cells[i] = mark === 'blank' ? null : Number(mark);
      change(cells);
    });
    get('undo-grid').onclick = () => { if (undo.length) { grid.cells = undo.pop(); paint(); } };
    get('reset-grid').onclick = () => { if (confirm('Clear all marks and blanks?')) change(grid.cells.map(() => 0)); };
    get('cancel-grid').onclick = cancel;
    if (p.grid) get('slider').onclick = () => {
      if (confirm(`Remove the grid and keep ${Number(p.progress)}% on the slider?`)) save({ grid: null });
    };
    if (p.grid) get('original').onclick = () => {
      if (confirm(`Remove the grid and restore the original ${Number(grid.previous) || 0}% instead?`))
        save({ grid: null, progress: Number(grid.previous) || 0 });
    };
    else get('resize-grid').onclick = () => { delete drafts.sections; undo = []; setup(); };
    get('save-grid').onclick = () => {
      try {
        const pct = gridProgress(grid);
        if (p.grid || confirm(`Switch from ${Number(p.progress)||0}% to ${pct}% based on these sections?`)) save({ grid });
      } catch (e) { toast(e.message); }
    };
    paint();
  }
  if (drafts.sections?.setup) setup();
  else if (grid) draw();
  else {
    box.innerHTML = button('track-grid','Track by sections');
    get('track-grid').onclick = setup;
  }
}
