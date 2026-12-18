// A numeric ID identifies a copy only inside its original logbook. Reserve
// durable matches before matching legacy rows, always one to one.
const text = value => String(value ?? '').trim().toLowerCase();
const compatible = (a,b) => ['shop','shape','dac_handle','artist','import_key'].every(
  field => !a[field] || !b[field] || text(a[field])===text(b[field]));
const legacy = row => JSON.stringify([row.id,row.created_at || '',text(row.title),
  text(row.shop),text(row.order_ref),text(row.shape),text(row.dac_handle)]);
const sameTitle = (a,b) => text(a.title)===text(b.title) && text(a.order_ref)===text(b.order_ref);

export function planRestore(existing,incoming) {
  const available = new Set(existing);
  const plan = new Map();
  const ids=new Set(), keys=new Set();
  for (const row of incoming) {
    if (!row || row.id==null || ids.has(row.id) || (row.backup_id && keys.has(row.backup_id)))
      throw new Error('Each painting in a backup needs a unique ID. Check the backup before restoring.');
    ids.add(row.id);
    if (row.backup_id) keys.add(row.backup_id);
    plan.set(row.id,{source:row, legacyKey:row.backup_id ? null : legacy(row)});
  }
  function reserve(entry,match) {
    entry.id=match.id;
    available.delete(match);
  }
  for (const entry of plan.values()) {
    const row=entry.source;
    const match=existing.find(p=>available.has(p) && (row.backup_id ?
      row.backup_id===p.backup_id : p.legacy_key===entry.legacyKey));
    if (match) reserve(entry,match);
  }
  for (const entry of plan.values()) {
    if (entry.id!=null) continue;
    const row=entry.source;
    const pool=[...available].filter(p=>compatible(p,row));
    const exact=pool.filter(p=>row.import_key ? p.import_key===row.import_key :
      !(row.backup_id && p.backup_id) && row.created_at && row.created_at===p.created_at && sameTitle(p,row));
    if (exact.length===1) { reserve(entry,exact[0]); continue; }
    entry.options=pool.filter(p=>sameTitle(p,row) && !(p.backup_id && row.backup_id));
  }
  const counts = new Map();
  for (const {options=[]} of plan.values()) for (const p of options)
    counts.set(p,(counts.get(p)||0)+1);
  for (const entry of plan.values()) {
    if (!entry.options) continue;
    const list=entry.options.filter(p=>available.has(p));
    if (list.length===1 && counts.get(list[0])===1) reserve(entry,list[0]);
    else if (list.length) entry.ambiguous=true;
  }
  return plan;
}

// Older files have no portable session identity. Consume matching occurrences
// once each so two identical sessions survive repeated restores.
export function missingSessions(here,incoming) {
  const ids=new Set(here.map(s=>s.backup_id).filter(Boolean));
  const match = s=>JSON.stringify([s.on || null, Number(s.minutes), s.note || '']);
  const counts=new Map();
  const older=new Map();
  for (const s of here) {
    const k=match(s);
    counts.set(k,(counts.get(k)||0)+1);
    if (!s.backup_id) older.set(k,(older.get(k)||0)+1);
  }
  const missing=[];
  for (const s of incoming) {
    const k=match(s);
    if (s.backup_id ? ids.has(s.backup_id) || older.get(k)>0 : counts.get(k)>0) {
      counts.set(k,(counts.get(k)||0)-1);
      if (!ids.has(s.backup_id)) older.set(k,(older.get(k)||0)-1);
    } else {
      missing.push(s);
      if (s.backup_id) ids.add(s.backup_id);
    }
  }
  return missing;
}
