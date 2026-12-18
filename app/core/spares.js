const clean = v => String(v ?? '').trim().slice(0,120);
export function identity(row) {
  const key = ['system','code','shape','finish'].map(k=>clean(row[k]).toUpperCase());
  if (key.some(x=>!x || x==='UNKNOWN') || !['SQUARE','ROUND'].includes(key[2])) return null;
  return JSON.stringify(key);
}
export const compatible = (a,b) => !!identity(a) && identity(a)===identity(b) && a.unit===b.unit;
const count = n => {
  if (!Number.isSafeInteger(+n) || +n<=0) throw new Error('Enter a positive whole quantity.');
  return +n;
};

export function entry(input) {
  const {id,kind,unit,project_id} = input;
  if (!['stock','need'].includes(kind) || !clean(input.code) || !['drills','bags','unknown'].includes(unit))
    throw new Error('Choose a unit and enter a drill code.');
  if (kind==='need' && !project_id) throw new Error('Choose a project for this shortage.');
  return {id,kind,project_id:project_id || null,unit,quantity:unit==='unknown'?null:count(input.quantity),
    code:clean(input.code), system:clean(input.system), shape:clean(input.shape),
    finish:clean(input.finish),location:clean(input.location)};
}

// Both stock and shortage are changed in the same versioned record.
export function adjust(state,op) {
  if (state.revision !== op.revision) throw new Error('Inventory changed. Reopen it before editing.');
  let rows = state.rows.map(r=>({...r}));
  const target = rows.find(r=>r.id===op.id);
  if (op.action==='add') rows.push(entry({...op.row,id:crypto.randomUUID()}));
  else if (!target) throw new Error('Entry no longer exists.');
  else if (op.action==='remove') rows = rows.filter(r=>r!==target);
  else if (op.action==='set') Object.assign(target,entry({...target,...op.row,id:target.id,kind:target.kind}));
  else if (op.action==='use') {
    const stock = rows.find(r=>r.id===op.stock);
    const n = count(op.quantity);
    if (target.kind!=='need' || stock?.kind!=='stock' || !compatible(target,stock) ||
        target.quantity < n || stock.quantity < n) throw new Error('Check compatibility and available quantities.');
    target.quantity -= n;
    stock.quantity -= n;
    rows = rows.filter(r=>r.quantity !== 0);
  } else throw new Error('Unknown inventory action.');
  return {version:1,revision:state.revision+1,rows};
}

export function mergeStock(state,incoming,map) {
  const rows = state.rows.slice();
  for (const raw of incoming || []) {
    if (!raw || typeof raw.id!=='string' || !raw.id || rows.some(r=>r.id===raw.id)) continue;
    const row = entry({...raw,project_id:map.get(raw.project_id)});
    rows.push(row);
  }
  return {version:1,revision:state.revision+1,rows};
}
