import { isTransfer } from './status.js';

// Older logbooks used a sale price alone, then a separate disposition.
// Upgrade on read. Once the new date fields exist, only status is authoritative.
// Keep legacy data for backup, including the original note and unknown dates.
export function currentProject(p) {
  if (!p || 'date_destashed' in p || 'date_gifted' in p) return p;
  let status = p.status;
  if (status !== 'wishlist' && !isTransfer(status)) {
    if (p.disposition === 'gifted') status = 'gifted';
    else if (p.disposition === 'sold' || p.disposition === 'destashed' ||
      (p.disposition !== 'owned' && p.sold_price != null && p.sold_price !== '')) status = 'destashed';
  }
  return { ...p, status,
    date_destashed: status === 'destashed' ? p.disposition_on || null : null,
    date_gifted: status === 'gifted' ? p.disposition_on || null : null };
}

export const isOwned = p => p.status !== 'wishlist' && !isTransfer(currentProject(p).status);
export const activeStash=p=>isOwned(p) && !['completed','abandoned'].includes(p.status);
export function remainingDrills(rows) {
  return Math.round(rows.filter(activeStash).reduce((n,p)=>n+(Number(p.drills)||0)*
    (1-Math.min(100,Math.max(0,Number(p.progress)||0))/100),0));
}
export function sales(rows) {
  const by=new Map();
  for (const p of rows) {
    if (p.status==='wishlist' || currentProject(p).status!=='destashed' || p.sold_price==null || p.sold_price==='') continue;
    const currency=p.sale_currency || 'Unknown';
    by.set(currency,(by.get(currency)||0)+Number(p.sold_price));
  }
  return [...by].map(([currency,n])=>({currency,total:Math.round(n*100)/100}));
}
