import { wasCompleted } from './status.js';
function favourite(rows,key) {
  const counts=new Map();
  for (const r of rows) if (r[key]) counts.set(r[key],(counts.get(r[key])||0)+1);
  if (!counts.size) return 'Unknown';
  const max=Math.max(...counts.values());
  const best=[...counts.keys()].filter(k=>counts.get(k)===max);
  return best.length===1 ? best[0] : 'Tie between '+best.length;
}
export function recap(t,period,projects,options,today) {
  const finished=projects.filter(p=>wasCompleted(p) && p.date_completed?.startsWith(period));
  const partial=period>=today.slice(0,period.length);
  const lines=[period + (partial?' · partial period':''), t.done+(t.done===1?' painting finished':' paintings finished'),
    t.placed.toLocaleString('en-GB')+' drills placed',t.hours+' hours · '+t.days+' active days',
    t.placementEstimated ? 'Includes placements estimated across active days'
      : 'Recorded activity · drill totals may include estimates'];
  if (options.favourites && finished.length)
    for (const k of ['artist','shape','shop']) lines.push('Top '+k+' · '+favourite(finished,k));
  if (options.spend) lines.push('Spend · '+(t.spendBy.map(s=>s.currency+' '+s.total.toFixed(2)).join(', ')||'Unknown'));
  if (options.titles) lines.push(...finished.slice(0,3).map(p=>p.title));
  return {lines:lines.map(s=>String(s).replace(/\s+/g,' ').slice(0,60)),
    pictures:options.pictures?finished.filter(p=>p.cover).slice(0,3).map(p=>p.cover):[]};
}
