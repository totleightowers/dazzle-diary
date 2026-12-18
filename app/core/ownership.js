export const dispositions=['owned','gifted','sold','destashed'];
export const disposition=p=>dispositions.includes(p.disposition)?p.disposition:'owned';
export const isOwned=p=>p.status!=='wishlist' && disposition(p)==='owned';
export const activeStash=p=>isOwned(p) && !['completed','abandoned'].includes(p.status);
export function remainingDrills(rows) {
  return Math.round(rows.filter(activeStash).reduce((n,p)=>n+(Number(p.drills)||0)*
    (1-Math.min(100,Math.max(0,Number(p.progress)||0))/100),0));
}
export function sales(rows) {
  const by=new Map();
  for (const p of rows) {
    if (p.status==='wishlist' || disposition(p)!=='sold' || p.sold_price==null || p.sold_price==='') continue;
    const currency=p.sale_currency || 'Unknown';
    by.set(currency,(by.get(currency)||0)+Number(p.sold_price));
  }
  return [...by].map(([currency,n])=>({currency,total:Math.round(n*100)/100}));
}
