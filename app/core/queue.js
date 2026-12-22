import { currentProject } from './ownership.js';
import { finishDate } from './pace.js';
export const available = p => ['notReceived','received'].includes(currentProject(p)?.status) && !(Number(p.progress)>0);
const date = d => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) ? d : '';

export function mergeQueue(list,incoming,ids) {
  const result=list.slice();
  for (const x of incoming) {
    const id=ids.get(x?.id);
    if (id && !result.some(r=>r.id===id)) result.push({id,earliest:date(x.earliest),deadline:date(x.deadline)});
  }
  return result;
}

export function schedule(list,projects,estimates,weekly,today) {
  let cursor=today;
  return list.map(item=>{
    const project=projects.find(p=>p.id===item.id);
    if (!available(project)) return {...item,project,unavailable:true};
    const start=cursor && item.earliest>cursor ? item.earliest : cursor;
    const hours=estimates[item.id]?.hours;
    cursor=start && finishDate(start,hours,weekly);
    return {...item,project,start,hours,end:cursor,late:!!(item.deadline && cursor && cursor>item.deadline)};
  });
}
