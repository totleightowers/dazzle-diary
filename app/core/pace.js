import { wasCompleted } from './status.js';
// A timed day counts once per project. Pair changes with minutes before pooling.
export function paceSamples(projects, sessions, history) {
  const kits = new Map(projects.map(p => [p.id,p]));
  const days = new Map();
  for (const x of sessions) {
    const n = Number(x.minutes);
    if (!(n > 0 && n <= 720) || !/^\d{4}-\d\d-\d\d$/.test(x.on)) continue;
    const key = x.project_id + '/' + x.on;
    const d = days.get(key) || { id:x.project_id, on:x.on, minutes:0, drills:0 };
    d.minutes += n;
    days.set(key,d);
  }
  for (const x of history) {
    const d = days.get(x.project_id + '/' + x.on);
    const n = Number(x.drills);
    if (d && n > 0 && Number.isFinite(n) && x.to <= 100 && x.from >= 0 && +x.to > +x.from)
      d.drills += n * (x.to - x.from) / 100;
  }
  return [...days.values()].filter(d => d.minutes <= 720 && d.drills > 0 && kits.get(d.id)?.drills > 0)
    .map(d => ({...d, kit:kits.get(d.id)}));
}

export function pace(p, samples, minMinutes = 60) {
  if (wasCompleted(p) || p.progress >= 100) return {remaining:0,hours:0};
  if (!(p.drills > 0 && Number.isFinite(+p.drills))) return {reason:'Add a drill count to estimate the work left.'};
  const remaining = p.drills * (100 - Math.max(0, Number(p.progress)||0)) / 100;
  const result = {remaining:Math.ceil(remaining), estimated:!!p.drills_estimated};
  const shape = String(p.shape || '').toLowerCase();
  for (const own of [true,false]) {
    const group = samples.filter(d => own ? d.id === p.id :
      d.id !== p.id && wasCompleted(d.kit) && ['round','square'].includes(shape)
        && String(d.kit.shape).toLowerCase() === shape);
    const days = new Set(group.map(d=>d.on)).size;
    const minutes = group.reduce((n,d)=>n+d.minutes,0);
    if (days < 3 || minutes < minMinutes) continue;
    const rate = group.reduce((n,d)=>n+d.drills,0) * 60 / minutes;
    return {...result, days, minutes, rate, hours:remaining/rate,
      source:own ? 'This project' : 'Completed ' + shape + ' kits',
      sampleEstimated:group.some(d=>d.kit.drills_estimated)};
  }
  return {...result,reason:'Log time and progress on at least 3 days and 60 minutes in total, here or on completed kits of the same shape.'};
}

export function finishDate(start, hours, weekly) {
  if (!Number.isFinite(hours) || hours < 0 || !(weekly > 0 && weekly <= 168)) return null;
  const end = new Date(Date.parse(start + 'T00:00:00Z') + Math.ceil(hours * 7 / weekly) * 86400000);
  return Number.isFinite(+end) && end.getUTCFullYear() < 10000 ? end.toISOString().slice(0,10) : null;
}
