/** Minimal promise wrapper over IndexedDB. Enough for one app, nothing more. */
const DB_NAME = 'logbook';
const DB_VERSION = 3;   // 2 added sessions, 3 added progress history

let dbp = null;
export function open() {
  if (dbp) return dbp;
  dbp = new Promise((ok, bad) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) {
        const s = db.createObjectStore('projects', { keyPath: 'id', autoIncrement: true });
        s.createIndex('status', 'status');
      }
      if (!db.objectStoreNames.contains('photos')) {
        const s = db.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
        s.createIndex('project_id', 'project_id');
      }
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
        s.createIndex('project_id', 'project_id');
      }
      /* Every change to a project's progress, so "diamonds placed in March" can
         be answered. Only the current percentage was ever kept, which says
         where a canvas is but nothing about when the work happened. */
      if (!db.objectStoreNames.contains('progress')) {
        const s = db.createObjectStore('progress', { keyPath: 'id', autoIncrement: true });
        s.createIndex('project_id', 'project_id');
      }
      if (!db.objectStoreNames.contains('catalogue')) {
        const s = db.createObjectStore('catalogue', { keyPath: ['shop', 'handle'] });
        s.createIndex('shop', 'shop');
      }
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => bad(req.error);
  });
  return dbp;
}

const run = async (store, mode, fn) => {
  const db = await open();
  return new Promise((ok, bad) => {
    const tx = db.transaction(store, mode);
    const out = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(out && out.__req ? out.__req.result : out);
    tx.onerror = () => bad(tx.error);
    tx.onabort = () => bad(tx.error);
  });
};
const wrap = (req) => ({ __req: req });

export const get = (store, key) => run(store, 'readonly', (s) => wrap(s.get(key)));
export const all = (store) => run(store, 'readonly', (s) => wrap(s.getAll()));
export const put = (store, value, key) => run(store, 'readwrite', (s) => wrap(key === undefined ? s.put(value) : s.put(value, key)));
export const del = (store, key) => run(store, 'readwrite', (s) => wrap(s.delete(key)));
export const clear = (store) => run(store, 'readwrite', (s) => wrap(s.clear()));

export const byIndex = (store, index, value) =>
  run(store, 'readonly', (s) => wrap(s.index(index).getAll(value)));

// Existing installations build this small, disposable index on first use.
// Keep the read and fill in one transaction so a simultaneous shop update
// can't leave an old index behind. No project or backup records are changed.
const SUMMARY_KEY = 'catalogue-summary-v1';
export async function catalogueSummary(summarise) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['meta', 'catalogue'], 'readwrite');
    const meta = tx.objectStore('meta');
    const cached = meta.get(SUMMARY_KEY);
    let summary;
    cached.onsuccess = () => {
      summary = cached.result;
      if (summary) return;
      const all = tx.objectStore('catalogue').getAll();
      all.onsuccess = () => {
        summary = summarise(all.result);
        meta.put(summary, SUMMARY_KEY);
      };
    };
    tx.oncomplete = () => resolve(summary);
    // A full disk can prevent saving the index. The computed result is
    // still usable for this session, and a later launch can retry.
    tx.onabort = () => summary ? resolve(summary) : reject(tx.error);
  });
}

/** Replace every row for one shop in a single transaction. */
export async function replaceShop(shopId, rows) {
  const db = await open();
  return new Promise((ok, bad) => {
    const tx = db.transaction(['catalogue', 'meta'], 'readwrite');
    tx.objectStore('meta').delete(SUMMARY_KEY);
    const s = tx.objectStore('catalogue');
    const cur = s.index('shop').openKeyCursor(IDBKeyRange.only(shopId));
    cur.onsuccess = () => {
      const c = cur.result;
      if (c) { s.delete(c.primaryKey); c.continue(); }
      else for (const r of rows) s.put(r);
    };
    tx.oncomplete = () => ok(rows.length);
    tx.onerror = () => bad(tx.error);
  });
}

/** Read and replace a single meta record inside one read-write transaction. */
export async function updateMeta(key, transform) {
  const db = await open();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('meta','readwrite');
    const store = tx.objectStore('meta');
    const request = store.get(key);
    let next;
    request.onsuccess = () => {
      try {
        next = transform(request.result);
        store.put(next,key);
      } catch (e) { reject(e); }
    };
    tx.oncomplete = () => resolve(next);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

// The timer and session move together, even if the app closes during Stop.
export async function finishTimer(decide) {
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['meta','sessions'],'readwrite');
    const meta=tx.objectStore('meta');
    const request=meta.get('timer');
    let result, saved;
    request.onsuccess=()=>{
      try {
        const timer=request.result;
        const decision=decide(timer);
        if (!decision) return;
        if (decision.timer) {
          meta.put(decision.timer,'timer');
          result=decision;
          return;
        }
        const now=new Date(decision.at).toISOString();
        result={project_id:timer.project_id,minutes:decision.minutes};
        saved=tx.objectStore('sessions').put({...result,note:null,on:now.slice(0,10),created_at:now});
        meta.delete('timer');
      } catch (e) { tx.abort?.(); reject(e); }
    };
    tx.oncomplete=()=>resolve(saved ? {...result,id:saved.result} : result);
    tx.onabort=tx.onerror=()=>reject(tx.error);
  });
}

// Check queue membership against the current projects in the same transaction.
// Read only queued projects and candidates, even for a large stash.
export async function updateQueue(candidates, transform) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['meta', 'projects'], 'readwrite');
    const meta = tx.objectStore('meta');
    const request = meta.get('queue');
    let next;
    request.onsuccess = () => {
      const items = request.result || [];
      const ids = new Set([...items.map(x => x.id), ...candidates]);
      const rows = new Map();
      function finish() {
        try {
          next = transform(items, rows);
          if (next !== items) meta.put(next, 'queue');
        } catch (e) { reject(e); }
      }
      if (!ids.size) return finish();
      const projects = tx.objectStore('projects');
      for (const id of ids) {
        const row = projects.get(id);
        row.onsuccess = () => {
          rows.set(id, row.result);
          if (rows.size === ids.size) finish();
        };
      }
    };
    tx.oncomplete = () => resolve(next);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

// Assign portable IDs once, including to logbooks created before this field.
// One transaction avoids overwriting a pending edit with a stale snapshot.
export async function ensureBackupIds() {
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['projects','sessions'],'readwrite');
    for (const table of ['projects','sessions']) {
      const store=tx.objectStore(table);
      const request=store.getAll();
      request.onsuccess=()=>{
        for (const row of request.result) if (!row.backup_id)
          store.put({...row,backup_id:crypto.randomUUID()});
      };
    }
    tx.oncomplete=()=>resolve(true);
    tx.onerror=tx.onabort=()=>reject(tx.error);
  });
}
