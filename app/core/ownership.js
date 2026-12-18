// Keep the original records intact. Before v3.63 a sold price was the
// entire sale record, including when the amount was zero.
export const outcomes = { owned: 'In stash', destashed: 'Destashed', gifted: 'Gifted' };

export function disposition(p) {
  if (p.disposition === 'sold' || p.disposition === 'destashed') return 'destashed';
  if (p.disposition === 'gifted' || p.disposition === 'owned') return p.disposition;
  return p.sold_price != null && p.sold_price !== '' ? 'destashed' : 'owned';
}

// A transfer has its own date. It never implies starting or completing a kit.
export function outcomeChange(p, next, today) {
  if (!Object.hasOwn(outcomes, next) || next === disposition(p) || p.status === 'wishlist') return {};
  return { disposition: next, disposition_on: next === 'owned' ? null : (p.disposition_on || today) };
}

export const isOwned=p=>p.status!=='wishlist' && disposition(p)==='owned';
export const activeStash=p=>isOwned(p) && !['completed','abandoned'].includes(p.status);
export function remainingDrills(rows) {
  return Math.round(rows.filter(activeStash).reduce((n,p)=>n+(Number(p.drills)||0)*
    (1-Math.min(100,Math.max(0,Number(p.progress)||0))/100),0));
}
export function sales(rows) {
  const by=new Map();
  for (const p of rows) {
    if (p.status==='wishlist' || disposition(p)!=='destashed' || p.sold_price==null || p.sold_price==='') continue;
    const currency=p.sale_currency || 'Unknown';
    by.set(currency,(by.get(currency)||0)+Number(p.sold_price));
  }
  return [...by].map(([currency,n])=>({currency,total:Math.round(n*100)/100}));
}
