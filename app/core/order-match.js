import { norm } from './match.js';

const ref = value => String(value || '').trim().replace(/^#/,'').toLowerCase();

// The order line is independent of what the painter calls the project. Use
// the original variant and occurrence so identical purchases stay distinct.
export function orderKey(kit, variant, occurrences) {
  const line = [kit.shop || 'dac', ref(kit.orderRef) || kit.orderDate || '',
    norm(kit.rawTitle), norm(variant)];
  const key = JSON.stringify(line);
  const copy = (occurrences.get(key) || 0) + 1;
  occurrences.set(key, copy);
  return encodeURIComponent(JSON.stringify([...line, copy]));
}

export function canLink(row, kit) {
  return (!row.shop || row.shop === kit.shop) &&
    (!row.order_ref || !kit.orderRef || ref(row.order_ref) === ref(kit.orderRef)) &&
    (!row.import_key || row.import_key === kit.key);
}

function compatible(row, kit) {
  if (!canLink(row,kit) || row.status === 'wishlist') return false;
  if (row.shape && kit.shape && norm(row.shape) !== norm(kit.shape)) return false;
  if (row.artist && kit.artist && norm(row.artist) !== norm(kit.artist)) return false;
  if (row.dac_handle && kit.handle) return row.dac_handle === kit.handle;
  return norm(row.title) === norm(kit.title);
}

// Claim exact line matches first. Never let one copy absorb two order lines,
// or guess which order belongs to an undated copy of a repeated purchase.
export function reconcile(kits, rows) {
  const used = new Set();
  const matches = new Map();
  function take(kit, row) {
    matches.set(kit,row);
    used.add(row.id);
  }
  const stored = new Map(rows.filter(r=>r.import_key).map(r=>[r.import_key,r]));
  for (const kit of kits) {
    const row = stored.get(kit.key);
    if (row && !used.has(row.id)) take(kit,row);
  }
  const candidates = new Map();
  for (const kit of kits) {
    if (matches.has(kit)) continue;
    const list = rows.filter(r=>!used.has(r.id) && compatible(r,kit));
    const sameOrder = list.filter(r=>r.order_ref && ref(r.order_ref)===ref(kit.orderRef));
    candidates.set(kit,sameOrder.length ? sameOrder : list);
  }
  for (const [kit,list] of candidates) {
    const options = list.filter(r=>!used.has(r.id));
    const row = options[0];
    if (!row) continue;
    const same = row.order_ref && ref(row.order_ref)===ref(kit.orderRef);
    const ambiguous = !same && (options.length>1 || [...candidates].some(([other,possible]) =>
      other!==kit && ref(other.orderRef)!==ref(kit.orderRef) && possible.includes(row)));
    if (ambiguous || (options.length>1 && options.some(r=>r.shape!==row.shape || r.dac_handle!==row.dac_handle))) {
      kit.reviewMatch=true;
      continue;
    }
    take(kit,row);
  }
  for (const kit of kits) {
    const row=matches.get(kit);
    kit.duplicate=!!row;
    kit.duplicateId=row?.id ?? null;
    kit.loggedTitle=row?.title;
    kit.loggedStatus=row?.status;
  }
}

export function refreshCounts(preview) {
  const fresh=preview.kits.filter(k=>!k.duplicate);
  const pricing = key=>fresh.filter(k=>k.priceSource===key).length;
  Object.assign(preview.summary,{
    kits:preview.kits.length, newKits:fresh.length, duplicates:preview.kits.length-fresh.length,
    received:fresh.filter(k=>k.status==='received').length,
    notReceived:fresh.filter(k=>k.status==='notReceived').length,
    uncertain:fresh.filter(k=>k.uncertain).length,
    pricing:{exact:pricing('order'),allocated:pricing('allocated'),list:pricing('catalogue'),
      none:fresh.filter(k=>!k.priceSource).length}
  });
}
