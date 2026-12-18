const fields = ['code','name','symbol','system','shape','finish','count'];
export function readLegend(text) {
  const symbols = new Set();
  const lines = text.split(/\r?\n/).filter(x=>x.trim());
  if (!lines.length || lines.length>500) throw new Error('Enter 1 to 500 colour rows.');
  return lines.map((line,i)=>{
    const parts = line.split('|').map(v=>v.trim());
    if (!parts[0] || parts.length>fields.length || parts.some(s=>s.length>120))
      throw new Error('Check code and columns on row '+(i+1));
    const r = Object.fromEntries(fields.map((f,j)=>[f,parts[j]||'']));
    if (r.symbol && symbols.has(r.symbol)) throw new Error('Repeated symbol on row '+(i+1));
    if (r.symbol) symbols.add(r.symbol);
    if (r.count && (!/^\d+$/.test(r.count) || !Number.isSafeInteger(+r.count)))
      throw new Error('Check count on row '+(i+1));
    r.count = r.count ? +r.count : null;
    return r;
  });
}
export const legendText = codes => codes.map(r=>fields.map(f=>r[f]??'').join(' | ')).join('\n');
