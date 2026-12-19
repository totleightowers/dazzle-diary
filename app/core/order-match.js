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

function sameKit(row, kit) {
  if (row.shape && kit.shape && norm(row.shape) !== norm(kit.shape)) return false;
  if (row.dac_handle && kit.handle) return row.dac_handle === kit.handle;
  if (row.artist && kit.artist && norm(row.artist) !== norm(kit.artist)) return false;
  return norm(row.title) === norm(kit.title);
}

// An extra reference is a receipt the painter has explicitly accounted for.
// It cannot supply purchase details or reserve a copy in the original order.
export const extraOrders = row => Array.isArray(row.extra_orders)
  ? row.extra_orders.filter(o=>typeof o?.key==='string' && o.key && typeof o.ref==='string') : [];

function otherOrder(row,kit) {
  return row.shop===kit.shop && row.status!=='wishlist' && sameKit(row,kit) &&
    !!ref(row.order_ref) && !!ref(kit.orderRef) && ref(row.order_ref)!==ref(kit.orderRef);
}

export function canConfirmOtherOrder(row,kit) {
  return otherOrder(row,kit) && !extraOrders(row).some(o=>ref(o.ref)===ref(kit.orderRef));
}

function compatible(row,kit) {
  return canLink(row,kit) && row.status!=='wishlist' && sameKit(row,kit);
}

// Only the occurrence may differ. A shared title or even a shared order
// number is insufficient evidence that two lines are the same variant.
export function canCombineCopies(row,kit,primaryKey) {
  if (!Number.isSafeInteger(kit.qty) || kit.qty<2 || !primaryKey || primaryKey===kit.key || !ref(kit.orderRef) ||
      row.shop!==kit.shop || !compatible(row,{...kit,key:primaryKey})) return false;
  try {
    const a=JSON.parse(decodeURIComponent(primaryKey));
    const b=JSON.parse(decodeURIComponent(kit.key));
    return [a,b].every(line=>Array.isArray(line) && line.length===5 &&
      line[0]===kit.shop && line[1]===ref(kit.orderRef) && line[2]===norm(kit.rawTitle) &&
      Number.isSafeInteger(line[4]) && line[4]>0) && a[3]===b[3] && a[4]!==b[4];
  } catch { return false; }
}

// Only the primary line reserves the painting. Extra lines always require
// a prior explicit decision, even when two copies appear on the same order.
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
  const extras = new Map();
  for (const row of rows) for (const order of extraOrders(row)) extras.set(order.key,row);
  for (const kit of kits) {
    const extra=matches.has(kit) ? null : extras.get(kit.key);
    if (extra) matches.set(kit,extra);
    kit.extraOrder=!!extra;
    kit.savedOrder=extra?.order_ref;
    kit.combinedCopy=!!extra && (!kit.savedOrder || ref(kit.savedOrder)===ref(kit.orderRef));
    delete kit.reviewMatch;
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
  const primaryKeys=new Map();
  for (const [kit,row] of matches) if (!kit.extraOrder) primaryKeys.set(row.id,kit.key);
  for (const kit of kits) {
    const row=matches.get(kit);
    if (!row && rows.some(r=>otherOrder(r,kit) || canCombineCopies(r,kit,primaryKeys.get(r.id)))) kit.reviewMatch=true;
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
