import {analyse} from './core/confetti.js';

const pct=n=>n==null?'unavailable':(100*n).toFixed(1)+'%';
function summary(r) {
  if (!r.n) return `Unavailable · ${r.unknown} unknown · ${r.blank} blank`;
  return `${r.unknown?'Partial · ':''}${r.n} labelled · ${r.unknown} unknown · ${r.blank} blank · ${pct(r.coverage)} coverage
    <br>${r.changes}/${r.edges} different neighbours · ${pct(r.switches)}
    <br>${r.entropy.toFixed(2)} bits · ${pct(r.small)} in small regions`;
}

export function chartPage(root,bar,grid) {
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div>
    <div class="scroll pad stack" style="padding-block:16px 32px">
      <h2>Colour changes</h2>
      <p>Experiment with a chart you have permission to use. Paste one label per drill, separated by spaces, one row per line.
        Use . for blanks and ? for unknowns. Edit and analyse again to correct errors. Input stays on this page.</p>
      <label>Symbol chart<textarea id="symbols" class="fld" rows="6" maxlength="524288" placeholder="A A B B&#10;A ? B ."></textarea></label>
      <button class="btn primary" id="analyse">Analyse locally</button>
      <p>Coverage counts known labels among nonblank cells. A higher share of unlike horizontal or vertical neighbours suggests more colour switching. Entropy measures colour variety in bits. Small regions contain at most three connected matching cells, ignoring diagonals. Blank and unknown cells are skipped. These measures don’t predict time or drill density.</p>
      <p>${grid?'Use the same orientation as the saved sections. Chart cell centres determine section membership. Blank sections are excluded.':'Set up section tracking to compare sections.'}</p>
      <div class="stack" id="chart-result" aria-live="polite"></div>
    </div></div>`;
  const out=document.getElementById('chart-result');
  document.getElementById('analyse').onclick=()=>{
    try {
      const result=analyse(document.getElementById('symbols').value,grid);
      if (!result) {out.textContent='Unavailable. Enter a chart first.';return;}
      const {total,sections,cols}=result;
      out.innerHTML=`<div class="panel pad-in"><h3>Whole chart</h3><p>${summary(total)}</p></div>`+
        (grid?sections.map((r,i)=>`<div class="panel pad-in">
          <h3>Row ${1+Math.floor(i/cols)} · column ${1+i%cols}</h3>
          <p>${summary(r)}</p>${r.switches==null?'':`<progress aria-label="Different neighbours" max="1" value="${r.switches}"></progress>`}
        </div>`).join(''):'');
    } catch(e) {out.textContent=e.message;}
  };
}
