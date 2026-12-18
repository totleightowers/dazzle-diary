export const label = s => String(s ?? '').trim().replace(/\s+/g,' ').slice(0,60);
export const tagKey = s => label(s).normalize('NFKC').toLowerCase();

export function mergeTags(current,incoming) {
  const tags = current.slice(), ids = new Map();
  for (const raw of incoming || []) {
    if (!label(raw?.name) || !raw.id || ids.has(raw.id)) continue;
    let found = tags.find(t=>tagKey(t.name) === tagKey(raw.name));
    if (!found) {
      const id = tags.some(t=>t.id===raw.id) ? crypto.randomUUID() : raw.id;
      found = {id,name:label(raw.name)};
      tags.push(found);
    }
    ids.set(raw.id,found.id);
  }
  return {tags,ids};
}
export const assigned = (project,tags) => tags.filter(t=>Array.isArray(project.tags) && project.tags.includes(t.id));
