import { STATUS, wasCompleted } from './status.js';
import { productUrl, shopById } from './shops.js';
import { isOwned } from './ownership.js';

export const exportFields = ['shop','shape','size','artist','status','links','price','notes','location'];
export function selection(projects,scope,filtered) {
  return projects.filter(p=>scope==='owned'?isOwned(p):scope==='filtered'?filtered.has(p.id):scope==='completed'?wasCompleted(p):p.status===scope);
}

const escape = x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export async function catalogueFile(rows,fields,gallery,thumbnail,progress,signal) {
  const parts=[`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Dazzle Diary catalogue</title>
    <style>body{margin:1rem auto;padding:0 1rem;max-width:64rem;color:#41233e;background:#fffdf9;font:1rem/1.5 sans-serif}
    h1,h2{font-family:Georgia,serif}h2{font-size:1.3rem;margin:.25em 0}
    main{display:grid;gap:1rem;grid-template-columns:${gallery?'repeat(auto-fit,minmax(min(100%,14rem),1fr))':'1fr'}}
    article{break-inside:avoid;overflow-wrap:anywhere;border-top:2px solid #bf8f7a;padding:.75rem 0}
    img,.missing{width:100%;height:12rem;object-fit:contain;background:#f5eee6}
    .missing{display:grid;place-items:center}a{color:#21604c}</style>
    </head><body><h1>Dazzle Diary · ${rows.length} paintings</h1><main>`];
  for (const [i,p] of rows.entries()) {
    if (signal.aborted) throw new Error('Export cancelled.');
    progress(i+1);
    const info = {shop:shopById(p.shop)?.name||p.brand,shape:p.shape,artist:p.artist,status:STATUS[p.status]?.label,
      size:p.width_in>0 && p.height_in>0 ? p.width_in+' × '+p.height_in+' in' : '',
      price:p.price!=null?(p.currency||'')+' '+p.price:'',notes:p.notes,location:p.location};
    const url = fields.includes('links') && productUrl(p.shop,p.dac_handle);
    const img = gallery && p.cover && await thumbnail(p.cover);
    const photo=img && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img)?
      `<img alt="" src="${img}">`:'<div class="missing">Picture unavailable</div>';
    parts.push(`<article>${gallery?photo:''}<h2>${escape(p.title)}</h2>${Object.entries(info)
      .filter(([k,v])=>v && fields.includes(k)).map(([k,v])=>`<div>${k} · ${escape(v)}</div>`).join('')}
      ${url?`<a href="${escape(url)}" rel="noreferrer">Shop listing</a>`:''}</article>`);
    if (i%8===0) await new Promise(resolve=>setTimeout(resolve,0));
  }
  if (signal.aborted) throw new Error('Export cancelled.');
  return parts.join('')+'</main></body></html>';
}
