import { api } from './api.js';
import { recap } from './core/recap.js';

async function poster({lines,pictures}) {
  const c=document.createElement('canvas');
  c.width=1080; c.height=1500;
  const ctx=c.getContext('2d');
  ctx.fillStyle='#4b2545'; ctx.fillRect(0,0,1080,1500);
  ctx.fillStyle='#fff9ee'; ctx.fillRect(45,45,990,1410);
  ctx.fillStyle='#427868';
  for (let i=0;i<9;i++) {
    ctx.save(); ctx.translate(120+105*i,128); ctx.rotate(Math.PI/4);
    ctx.fillStyle=['#bf6a58','#427868','#d3a65c'][i%3]; ctx.fillRect(-17,-17,34,34); ctx.restore();
  }
  ctx.fillStyle='#4b2545'; ctx.textAlign='center'; ctx.font='bold 70px serif';
  ctx.fillText('Dazzle Diary',540,250);
  lines.forEach((line,i)=>{
    ctx.font=i>=1 && i<=3?'bold 54px serif':'36px sans-serif';
    ctx.fillStyle=i===1?'#26705d':'#4b2545';
    ctx.fillText(line,540,330+i*70,900);
  });
  for (const [i,name] of pictures.entries()) {
    try {
      const response=await fetch('/covers/'+encodeURIComponent(name));
      const bitmap=await createImageBitmap(await response.blob());
      const scale=Math.min(270/bitmap.width,250/bitmap.height);
      const w=bitmap.width*scale, height=bitmap.height*scale;
      ctx.drawImage(bitmap,230+i*310-w/2,1290-height/2,w,height);
      bitmap.close();
    } catch { /* a missing cover leaves the totals intact */ }
  }
  return c.toDataURL('image/png');
}

export async function showRecap(root,period,bar,today,toast) {
  const [s,projects]=await Promise.all([api('/summary?year='+period.slice(0,4)+'&month='+period.slice(5)),api('/projects')]);
  const get=id=>document.getElementById(id);
  root.innerHTML=`<div class="screen reading"><div class="topbar">${bar}</div>
    <div class="scroll pad stack" style="padding-block:16px 32px"><p>Choose what to include from finished paintings. Preview up to three titles or pictures. Spending covers purchases in the period.</p>
      <div id="recap-options" class="tool-actions">${['favourites','spend','titles','pictures'].map(k=>
        `<label><input type="checkbox" id="recap-${k}"> ${k}</label>`).join('')}</div>
      <img id="poster" alt="Recap preview" style="width:100%;max-width:440px" hidden>
      <div class="tool-actions"><button class="btn primary" id="recap-png" disabled>Share PNG</button>
      <button class="btn ghost" id="recap-text">Share text</button></div>
      <pre id="recap-copy" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>
    </div></div>`;
  let revision=0;
  const update=async()=>{
    const rev=++revision;
    const options=Object.fromEntries(['favourites','spend','titles','pictures'].map(k=>[k,get('recap-'+k).checked]));
    const result=recap(s.totals,period,projects,options,today);
    get('recap-copy').textContent=['Dazzle Diary',...result.lines].join('\n');
    get('recap-png').disabled=true;
    const img=get('poster');
    img.hidden=true;
    try {
      const url=await poster(result);
      if (rev!==revision || img!==get('poster')) return;
      img.src=url; img.hidden=false;
      get('recap-png').disabled=false;
    } catch { toast('Picture unavailable. You can still share the text.'); }
  };
  function share(kind,data) {
    if (!window.LogbookNative?.shareRecap?.(kind,data)) toast('Sharing unavailable. Copy the text below.');
  }
  get('recap-options').onchange=update;
  get('recap-png').onclick=()=>share('png',get('poster').src.split(',')[1]);
  get('recap-text').onclick=()=>share('text',get('recap-copy').textContent);
  await update();
}
