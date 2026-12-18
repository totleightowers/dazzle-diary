import { api } from './api.js';
import { fingerprint, rankPictures } from './core/image-match.js';

export async function raster(blob, trim = 0) {
  if (!blob?.size || blob.size > 24*1024*1024 || !/^image\/(png|jpeg|webp|gif)$/i.test(blob.type))
    throw new Error('Choose a PNG, JPEG, GIF or WebP up to 24 MB.');
  const img = await createImageBitmap(blob);
  try {
    const c = document.createElement('canvas');
    c.width = 9; c.height = 8;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const cut = img.height * trim;
    ctx.drawImage(img,0,cut,img.width,img.height-2*cut,0,0,9,8);
    return fingerprint(ctx.getImageData(0,0,9,8).data);
  } finally { img.close(); }
}

async function cachedPrint(name) {
  // A forced gallery refresh can reuse a filename. Match bytes before reusing a print.
  const res = await fetch('/covers/' + encodeURIComponent(name), {cache:'no-store'});
  if (!res.ok) throw new Error('Missing cover');
  const blob = await res.blob();
  const digest = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  const key = Array.from(new Uint8Array(digest)).join('.');
  const old = await api('/picture-index?file='+encodeURIComponent(name));
  if (old?.key === key && /^[01]{64}$/.test(old.bits)) return old.bits;
  const bits = await raster(blob);
  await api('/picture-index',{method:'POST',body:JSON.stringify({name,key,bits})});
  return bits;
}

export function picturePicker(h, status, shop) {
  const input = document.getElementById('picture-file');
  const result = document.getElementById('picture-result');
  input.onchange = async () => {
    if (!input.files?.length) return;
    input.disabled = true;
    try {
      const query = await raster(input.files[0], Number(document.getElementById('picture-trim').value)||0);
      input.value = '';
      const rows = await api('/projects');
      const indexed = [], seen = new Map();
      for (const [i,project] of rows.entries()) {
        if (!result.isConnected) return;
        result.textContent = `Checking ${i+1} of ${rows.length}…`;
        let files;
        try { files = JSON.parse(project.covers); } catch {}
        const prints = [];
        for (const file of new Set([project.cover,...(Array.isArray(files)?files:[])])) {
          if (typeof file !== 'string' || !file || /[:/\\]/.test(file)) continue;
          if (!seen.has(file)) seen.set(file,await cachedPrint(file).catch(()=>null));
          if (seen.get(file)) prints.push(seen.get(file));
        }
        if (prints.length) indexed.push({project,prints});
      }
      const hits = rankPictures(query,indexed);
      result.innerHTML = `<p>${indexed.length} of ${rows.length} projects indexed. Only cached pictures count.
        ${hits.length ? 'Possible artwork matches, closest first.' : 'No close pictures found. You may still own this painting.'}
        Check the actual listing before buying. A visual match cannot confirm a listing.</p>` +
        hits.map(({project:p,distance})=>`<button class="panel pad-in wide" data-go="#/p/${Number(p.id)}">
          ${p.cover?`<img width="64" height="64" style="object-fit:contain;float:left" alt="" src="/covers/${h(encodeURIComponent(p.cover))}">`:''}
          <strong>${h(p.title)}</strong><br>${h(shop(p.shop)?.name || p.brand || 'Unknown shop')} · ${h(status(p.status).label)}
          <br>${distance} of 64 features differ</button>`).join('');
    } catch { result.textContent = 'Could not compare that picture. Try a smaller JPEG or PNG.'; }
    finally { input.value = ''; input.disabled = false; }
  };
}
