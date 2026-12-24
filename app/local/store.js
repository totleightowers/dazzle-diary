import { planRestore, missingSessions } from '../core/restore.js';
/**
 * The whole server, reimplemented in the browser.
 *
 * Same routes, same shapes, same core logic — only the storage differs. The
 * catalogue lives in IndexedDB but is held in memory while the app runs (about
 * 7,700 rows, a few MB) so matching and search stay simple and instant.
 * Everything the shops serve goes through the native proxy, which is what lets
 * a page fetch another origin at all.
 */
import { isOwned, currentProject, remainingDrills, sales } from '../core/ownership.js';
import { mergeQueue, available } from '../core/queue.js';
import { elapsed, reviewLimit, transition, stop } from '../core/timer.js';
import { readLegend } from '../core/legend.js';
import { adjust, mergeStock } from '../core/spares.js';
import { assigned, mergeTags, label, tagKey } from '../core/tags.js';
import { pace, paceSamples } from '../core/pace.js';
import { gridProgress } from '../core/progress-grid.js';
import * as idb from './idb.js';
import { SHOPS, shopById, toRow } from '../core/shops.js';
import { norm } from '../core/match.js';
import { reconcile, canLink, canConfirmOtherOrder, canCombineCopies, extraOrders, refreshCounts } from '../core/order-match.js';
import { buildPreview } from '../core/import.js';
import { readXlsx, looksLikeXlsx } from '../core/xlsx.js';
import { parseDacWorkbook, isDacWorkbook } from '../core/dacworkbook.js';
import { parseDacOrders } from '../core/dacorders.js';
import { canTime, recordStart, parseHolds, applyStatus, isTransfer, wasCompleted } from '../core/status.js';
import { estimateDrills } from '../core/estimate.js';
import { stashForecast } from '../core/forecast.js';
import { drillKind, byDrill, drillQuery, drillMatches } from '../core/drills.js';
import { readPalette, paletteSection } from '../core/palette.js';
import { originalImage } from '../core/images.js';
import { colourStats, distinctDrills, leanings } from '../core/colourstats.js';
import { DAC_STATUS, readSyncResult, cleanColour } from '../core/dacsync.js';
import { normalise as normaliseChallenge, evaluate as evaluateChallenge, activityDays,
         describe as describeChallenge, isComplete } from '../core/challenges.js';

export const PROXY = '/__net/?url=';
const via = (url) => PROXY + encodeURIComponent(url);
const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------ catalogue in memory */
// Share in-flight reads, too. A sync can invalidate a pending read without
// its completion later overwriting the newer catalogue.
function memoiseRead(read) {
  let pending;
  const get = () => {
    if (!pending) {
      const current = pending = read();
      current.catch(() => { if (current === pending) pending = null; });
    }
    return pending;
  };
  get.invalidate = () => { pending = null; };
  return get;
}

const summary = memoiseRead(() => idb.catalogueSummary(rows => {
  const per = {}, variants = new Map();
  for (const r of rows) {
    if (r.kind === 'kit') per[r.shop] = (per[r.shop] || 0) + 1;
    if (r.shop === 'dac' && r.variant_id) variants.set(r.handle, r.variant_id);
  }
  return { per, total: rows.length, variants };
}));

const catalogue = memoiseRead(async () => {
  const rows = await idb.all('catalogue');
  const byNorm = new Map();
  const index = (key, product) => {
    if (!byNorm.has(key)) byNorm.set(key, []);
    byNorm.get(key).push(product);
  };
  for (const r of rows) {
    // Orders may include the artist and edition in the merchant's title.
    index(r.title_norm, r);
    if (r.listingTitle) {
      const full = norm(r.listingTitle);
      if (full !== r.title_norm) index(full, r);
      for (const option of r.options || []) {
        const selected = { ...r, ...option, options: null };
        index(norm(r.listingTitle + ' - ' + option.variant_title), selected);
      }
    }
  }
  return { rows, byNorm };
});

// Keep one stored product per handle. Browse, facets and search need each
// drill shape before applying stock, price, dimensions or pagination.
function catalogueChoices(rows) {
  return rows.flatMap(r => r.options ? r.options.map(option => ({ ...r, ...option })) : r);
}

function catFor(shopId, cache) {
  return {
    byHandle: (h) => cache.rows.find(r => r.handle === h && (!shopId || r.shop === shopId)) || null,
    byTitle: (n) => {
      const hits = (cache.byNorm.get(n) || []);
      return shopId ? hits.filter(r => r.shop === shopId) : hits;
    },
    byPrefix: (n) => {
      const p = n + ' ';
      const hits = cache.rows.filter(r => (!shopId || r.shop === shopId) && r.title_norm.startsWith(p));
      hits.sort((a, b) => a.title_norm.length - b.title_norm.length || a.title.localeCompare(b.title));
      return hits.slice(0, 80);
    }
  };
}

/* A cover taken from your own photo is named so the rest of the app can tell
   it from one fetched off a listing: backfill leaves it alone, and relinking
   to another product does not throw it away. */
export const isOwnCover = (f) => !!f && /^own-/.test(String(f));

const onDisk = (f) => !!f && !!Native()?.exists('covers/' + f);
const gallery = (row) => { try { return JSON.parse(row.covers || '[]'); } catch { return []; } };

/** Pull a project's cover gallery off its listing. Returns [] if it has none. */
const asList = (v) => Array.isArray(v) ? v
  : (() => { try { return JSON.parse(v || '[]'); } catch { return []; } })();

/* A catalogue row can carry no picture: a shop that has changed its feed since
   the last sync, or a listing added after it. Rather than leave the kit blank
   everywhere it appears, ask the shop for that one product. The answer is
   written back onto the row, so this costs one request per kit, once. */
async function liveImages(shopId, handle) {
  const shop = shopById(shopId);
  if (!shop || !handle) return [];
  const abs = (u) => String(u || '').replace(/^\/\//, 'https://');
  try {
    if (shop.platform === 'woo') {
      const j = await fetchJson(`https://${shop.domain}/wp-json/wc/store/v1/products?slug=${encodeURIComponent(handle)}`);
      return ((j[0] || {}).images || []).map(i => abs(i.src)).filter(Boolean).slice(0, 6);
    }
    const j = await fetchJson(`https://${shop.domain}/products/${encodeURIComponent(handle)}.js`);
    const list = (j.images || []).map(abs).filter(Boolean);
    return (list.length ? list : [abs(j.featured_image)].filter(Boolean)).slice(0, 6);
  } catch { return []; }
}

/* Some shops publish the canvas size, the diamond count and the colour count on
   the product page and nowhere in the feed. The page is far too heavy to fetch
   for every kit at sync time — Munimade's is over 100KB and it has 133 kits —
   so it is fetched only for a kit you actually own, once, and the answer is
   written onto the catalogue row so it is never asked for twice. */
async function liveSpec(shopId, handle) {
  const shop = shopById(shopId);
  if (!shop || !shop.spec || !handle) return null;
  try {
    const res = await fetch(via(`https://${shop.domain}/products/${encodeURIComponent(handle)}`));
    if (!res.ok) return null;
    const found = shop.spec(await res.text()) || {};
    return Object.keys(found).length ? found : {};
  } catch { return null; }
}

const SPEC_FIELDS = ['width_in', 'height_in', 'drills', 'colors', 'special'];
/* An estimated diamond count is a guess standing in for a fact, so it does not
   count as filled: without this the estimate blocked the shop's real number
   from ever being fetched, and a guess would have outlived the truth. */
const blank = (r, f) => r[f] == null || (f === 'drills' && !!r.drills_estimated);
const needsSpec = (r) => !!r && SPEC_FIELDS.some(f => blank(r, f));

/** Fill a catalogue row's spec from the shop's own page. Returns the row. */
async function specForRow(row) {
  if (!row || row.spec_checked || !needsSpec(row)) return row;
  const shop = shopById(row.shop);
  if (!shop || !shop.spec) return row;
  const found = await liveSpec(row.shop, row.handle);
  if (!found) return row;                 // offline: ask again next time
  for (const f of SPEC_FIELDS) if (row[f] == null && found[f] != null) row[f] = found[f];
  row.spec_checked = 1;                   // a page with nothing on it is not re-read
  try { await idb.put('catalogue', row); } catch { /* memory is enough for now */ }
  return row;
}

/** The row's pictures, going to the shop if the row itself has none. */
async function listingImages(shopId, handle) {
  const cache = await catalogue();
  const c = cache.rows.find(r => r.shop === shopId && r.handle === handle);
  const known = c ? (asList(c.images).length ? asList(c.images) : (c.image ? [c.image] : [])) : [];
  if (known.length) return known;
  const live = await liveImages(shopId, handle);
  if (live.length && c) {
    c.image = live[0];
    c.images = JSON.stringify(live);
    try { await idb.put('catalogue', c); } catch { /* the in-memory row is enough for now */ }
  }
  return live;
}

/* These canvases need enough detail to read drill codes when zoomed. Request
   the published original, removing any preview dimensions already in its URL.

   COVER_FIDELITY is the level a project's pictures were fetched at, not a flag,
   so that raising it catches up everything fetched under the old one. 1 was the
   1600px pass; 2 requested no extra width but reused thumbnail URLs/files;
   3 removes existing resize parameters and uses new cache filenames. */
const COVER_WIDTH = null;
const COVER_FIDELITY = 3;

async function listingCovers(row, force = false) {
  if (!row.dac_handle) return [];
  const urls = await listingImages(row.shop || 'dac', row.dac_handle);
  if (!urls.length) return [];
  return cacheGallery(`${row.shop || 'dac'}-${row.dac_handle}`, urls, COVER_WIDTH, force);
}

/* Re-fetch at full width under this fidelity's filenames. Android caches media
   URLs as immutable, so overwriting an old filename can keep showing its old
   thumbnail. Keep the previous gallery until every replacement is saved. */
async function hifiCovers(row) {
  if (!needsHifi(row)) return false;
  const g = await listingCovers(row, true);
  if (!g.length) return false;
  const own = isOwnCover(row.cover) ? [row.cover] : [];
  const all = [...own, ...g];
  row.cover = all[0];
  row.covers = all.length > 1 ? JSON.stringify(all) : null;
  row.cover_hifi = COVER_FIDELITY;
  return true;
}

/* Everything added before covers were fetched at full width is still carrying
   the thumbnail. Catch them up, once each. */
export async function upgradeCovers(onProgress) {
  await catalogue();
  const rows = await projects();
  let done = 0;
  for (const row of rows) {
    if (!needsHifi(row)) continue;
    if (!await hifiCovers(row)) continue;
    row.updated_at = nowIso();
    await idb.put('projects', row); done++; onProgress?.(done, row.title);
  }
  return done;
}

/* The trial of three ends once a press is seen to work. Versioned, because
   earlier builds ended it on results that were not true: every kit looking
   already ticked, then every kit after the first reading the first one's
   "ticked". A new version means a new trial. */
const DAC_TRIAL = 3;

/** The DAC variant a project is linked to, through its catalogue listing. */
async function variantOf(row) {
  if (!row || (row.shop || 'dac') !== 'dac' || !row.dac_handle) return null;
  return (await summary()).variants.get(row.dac_handle) || null;
}

const needsHifi = (r) => !!r && !!r.dac_handle && (Number(r.cover_hifi) || 0) < COVER_FIDELITY;

/* What the logbook's colour filters need to know about each kit, worked out
   here once rather than by the screen on every tap: which drill codes it holds,
   which specialty finishes, how many colours, and which families its palette
   leans towards. A kit with no colour list gets nothing — the filters leave it
   out rather than guessing. Codes are kept upper-case, so "b5200" picked in the
   filter finds "B5200" in a list. */
async function colourFacts(rows) {
  const out = new Map();
  const legends = (await idb.get('meta', 'legends')) || {};
  if (!Object.keys(legends).length && !rows.some(r=>r.local_legend)) return out;
  const { variants: variantBy } = await summary();
  const drills = (await idb.get('meta', 'drills')) || {};
  for (const r of rows) {
    const v = (r.shop || 'dac')==='dac' && variantBy.get(r.dac_handle);
    const list = r.local_legend?.codes || (v && legends[v] ? legends[v].codes : null);
    if (!list || !list.length) continue;
    const filled = r.local_legend ? list : list.map((c) => ({ ...c, hex: c.hex || (drills[c.code] || {}).hex || null }));
    out.set(r.id, {
      n: new Set(list.map((c) => c.code + '|' + (c.finish || ''))).size,
      codes: [...new Set(list.map((c) => String(c.code).toUpperCase()))],
      finishes: [...new Set(list.map((c) => c.finish).filter(Boolean))],
      leans: leanings(filled)
    });
  }
  return out;
}

/* Fill in the blanks on projects you own, from the shops that publish more on
   their product page than in their feed. One request per project that is still
   missing something, once — a kit whose page turns out to say nothing is marked
   so it is never asked about again. Anything you typed yourself is left alone:
   only fields that are still empty get filled. */
export async function backfillSpec(onProgress) {
  const cache = await catalogue();
  const rows = await projects();
  let done = 0;
  for (const row of rows) {
    if (!row.dac_handle || !needsSpec(row)) continue;
    const shop = shopById(row.shop || 'dac');
    if (!shop || !shop.spec) continue;
    const listing = cache.rows.find(r => r.shop === shop.id && r.handle === row.dac_handle);
    const found = listing ? await specForRow(listing) : null;
    if (!found) continue;
    let changed = false;
    for (const f of SPEC_FIELDS) {
      if (blank(row, f) && found[f] != null) { row[f] = found[f]; changed = true; }
    }
    // a counted number is not an estimate any more
    if (changed && row.drills && row.drills_estimated) row.drills_estimated = 0;
    if (changed) {
      row.updated_at = nowIso();
      await idb.put('projects', row); done++; onProgress?.(done);
    }
  }
  return done;
}

/** Fetch covers for any project still missing one. Safe to call repeatedly. */
export async function backfillCovers(onProgress) {
  await catalogue();
  const rows = await projects();
  let done = 0;
  for (const row of rows) {
    if (!row.dac_handle) continue;
    /* A main cover on disk is not enough: the carousel is driven by `covers`,
       and a row can have six filenames listed with only the first present —
       which is what a restore used to leave behind. Check the whole list. */
    const own = isOwnCover(row.cover) ? [row.cover] : [];
    const listed = gallery(row).filter(f => !isOwnCover(f));
    const haveCover = !!row.cover && onDisk(row.cover);
    const haveAll = listed.length ? listed.every(onDisk) : haveCover;
    if (haveCover && haveAll) continue;
    const g = await listingCovers(row);
    if (g.length) {
      const all = [...own, ...g];
      row.cover = all[0];
      row.covers = all.length > 1 ? JSON.stringify(all) : null;
      await idb.put('projects', row); done++; onProgress?.(done);
    }
  }
  return done;
}

/* Drill colours, from the kit's own page.
 *
 * Diamond Art Club prints the whole colour list on every product page, for
 * anyone — no account, no "already purchased" tick, and kits you have only
 * wished for as well as the ones you own. That page is the better source: it
 * carries DMC's name and the colour itself, not just the code, and it has
 * lists for kits DAC's own logbook says it is still reviewing.
 *
 * The list lives in one section of the page, and Shopify will render that
 * section on its own — about a tenth of the bytes. The section's name comes
 * from the theme, so it is learnt from the first full page fetched and then
 * used for the rest; a section that comes back without a colour list falls
 * back to the whole page before the kit is given up on.
 */
export async function fetchPalettes(rows, onProgress) {
  const legends = (await idb.get('meta', 'legends')) || {};
  const known = (await idb.get('meta', 'drills')) || {};
  let section = await idb.get('meta', 'dacSection');
  let done = 0, found = 0, none = 0, failed = 0;

  /* Always asked for the kit's own variant, so a listing sold in several
     sizes shows the colours of the one you have rather than whichever the
     page happens to open on. */
  const page = async (row, useSection) => {
    const qs = new URLSearchParams();
    if (row.variant) qs.set('variant', String(row.variant));
    if (useSection) qs.set('section_id', useSection);
    const url = `https://www.diamondartclub.com/products/${encodeURIComponent(row.handle)}`
      + (qs.toString() ? '?' + qs : '');
    const res = await fetch(via(url), { headers: { Accept: 'text/html' } });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.text();
  };
  /* The page names the SKU its list belongs to. One that is not this kit's is
     another variant's colours, and is worse than none. */
  const mine = (row, read) => !read.sku || !row.sku
    || String(read.sku).toUpperCase() === String(row.sku).toUpperCase();

  for (const row of rows) {
    onProgress?.(done, row.title);
    try {
      let read = null;
      if (section) {
        try { read = readPalette(await page(row, section)); }
        catch (e) {
          /* A section that is not there any more means DAC published a new
             theme and renamed it — so it is forgotten, and learnt again from
             the next whole page, rather than every kit after it failing. */
          if (e.status === 404) { section = null; await idb.del('meta', 'dacSection'); }
          else throw e;
        }
      }
      if (!read) {
        // the whole page: slower, but it needs no section name at all
        const html = await page(row, null);
        read = readPalette(html);
        const learnt = paletteSection(html);
        if (learnt && learnt !== section) { section = learnt; await idb.put('meta', section, 'dacSection'); }
      }
      if (read && mine(row, read)) {
        const codes = read.colours.map(cleanColour).filter(Boolean);
        if (codes.length) {
          legends[row.variant] = { codes, at: nowIso(), shape: read.shape || null, from: 'page',
            ...(read.totalDrills != null ? { totalDrills: read.totalDrills } : {}) };
          for (const c of codes) if (c.hex) known[c.code] = { code: c.code, name: c.name, hex: c.hex };
          found++;
        } else none++;
      } else none++;
    } catch (e) { failed++; }   // one kit's page failing is not the run failing
    done++;
    onProgress?.(done, row.title);
    await sleep(350);
  }
  await idb.put('meta', legends, 'legends');
  await idb.put('meta', known, 'drills');
  return { found, none, failed, done };
}

/* -------------------------------------------------------------------- jobs */
const jobs = new Map();
const newJob = (id) => {
  const j = { id, state: 'running', done: 0, total: 0, message: '', result: null, error: null };
  jobs.set(id, j);
  return j;
};

/* ------------------------------------------------------------------- sync */
async function fetchJson(url) {
  const res = await fetch(via(url), { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    /* The shell puts the real reason in the body — "host not allowed:
       munimade.com" is a fixable thing to be told, and "HTTP 500" is not. */
    let why = '';
    try { why = (await res.text()).trim().slice(0, 120); } catch { /* no body to read */ }
    throw new Error(why && !/^\s*</.test(why) ? `${why} (HTTP ${res.status})` : `HTTP ${res.status}`);
  }
  return res.json();
}

async function syncOne(shop, job, want) {
  const products = [];
  let page = 1;
  while (page <= 60) {
    const url = shop.platform === 'woo'
      ? `https://${shop.domain}/wp-json/wc/store/v1/products?per_page=100&page=${page}`
      : `https://${shop.domain}/products.json?limit=250&page=${page}${want ? '&currency=' + encodeURIComponent(want) : ''}`;
    const perPage = shop.platform === 'woo' ? 100 : 250;
    let json;
    try { json = await fetchJson(url); }
    catch (e) { if (page > 1) break; throw e; }
    const batch = Array.isArray(json) ? json : (json.products || []);
    if (!batch.length) break;
    products.push(...batch);
    if (job) job.message = `${shop.name} · ${products.length.toLocaleString()} products`;
    if (batch.length < perPage) break;
    page++;
    await sleep(400);
  }
  const ctx = shop.context ? await shop.context((path) => fetchJson(`https://${shop.domain}${path}`)) : null;
  const rows = products.map(p => toRow(shop, p, ctx)).filter(Boolean)
                       .map(r => ({ ...r, title_norm: norm(r.title),
                                    currency: (shop.platform !== 'woo' && want) ? want : r.currency }));
  await idb.replaceShop(shop.id, rows);
  catalogue.invalidate();
  summary.invalidate();
  const kits = rows.filter(r => r.kind === 'kit').length;
  return { shop: shop.id, name: shop.name, seen: products.length, kits, other: rows.length - kits };
}

/* ------------------------------------------------------------- projects */
const PROJECT_FIELDS = ['title','artist','status','shape','coverage','width_in','height_in','colors','drills',
  'special','drills_estimated','brand','source','price','price_source','shipping','tax','currency','sold_price','hours','progress','grid','tags','location','date_destashed','date_gifted','disposition_note','sale_currency',
  'date_ordered','date_received','date_started','date_completed','order_ref','order_total','order_items',
  'order_flag','dac_handle','shop','cover','covers','cover_hifi','notes','holds','rating'];

const hasKit = p => isOwned(p) && p.status!=='notReceived';
const projects = async () => (await idb.all('projects')).map(currentProject);
const getProject = async id => currentProject(await idb.get('projects', id));

// A legacy queue or backup can still reference a painting that is no longer waiting to start.
function eligibleQueue(ids = [], edit = items => items) {
  return idb.updateQueue(ids, (items, rows) => {
    const valid = items.filter(x => available(rows.get(x.id)));
    return edit(valid.length === items.length ? items : valid, rows);
  });
}

const removeFromQueue = id => idb.updateMeta('queue', (items = []) => items.filter(x => x.id !== id));
const emptyStock = {version:1,revision:0,rows:[],deletedIds:[]};
const getTags = async () => await idb.get('meta','tags-v1') || [];

async function withPhotos(p) {
  if (!p) return p;
  p.photos = (await idb.byIndex('photos', 'project_id', p.id))
    .map(({ id, file, caption, taken_at }) => ({ id, file, caption, taken_at }));
  p.progress_history = (await idb.byIndex('progress', 'project_id', p.id))
    .map(({ id, on, at, from, to, drills }) => ({ id, on, at, from, to, drills }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  p.sessions = (await idb.byIndex('sessions', 'project_id', p.id))
    .map(({ id, on, minutes, note, backup_id }) => ({ id, on, minutes, note, backup_id }))
    .sort((a, b) => String(b.on).localeCompare(String(a.on)) || b.id - a.id);
  return p;
}

/* `hours` is no longer typed in: it is the sum of the sessions, kept on the
   row so the stats, the CSV and the cards can go on reading one number. */
async function recountHours(projectId) {
  const mins = (await idb.byIndex('sessions', 'project_id', projectId))
    .reduce((n, x) => n + (Number(x.minutes) || 0), 0);
  const row = await getProject(projectId);
  if (!row) return 0;
  const hours = Math.round(mins / 60 * 100) / 100;
  if (row.hours !== hours) { row.hours = hours; row.updated_at = nowIso(); await idb.put('projects', row); }
  return hours;
}

// Legacy prices without a code were recorded in GBP. Keep the same
// grouping for the headline, records, shop breakdown and recap.
const purchaseCurrency = row => row.currency || 'GBP';
function spending(rows, preferred) {
  const groups = new Map();
  for (const row of rows) {
    if (row.price == null || row.price === '') continue;
    const currency = purchaseCurrency(row);
    const group = groups.get(currency) || { currency, total: 0, n: 0 };
    group.total += Number(row.price) || 0;
    group.n++;
    groups.set(currency, group);
  }
  // Amounts in different currencies have no common scale. Prefer the
  // selected currency, then the one with the most priced paintings.
  return [...groups.values()].map(g => ({ ...g, total: Math.round(g.total * 100) / 100 }))
    .sort((a, b) => Number(b.currency === preferred) - Number(a.currency === preferred)
      || b.n - a.n || a.currency.localeCompare(b.currency));
}

function shopSpending(rows, preferred) {
  const shops = new Map();
  for (const row of rows) {
    const name = row.brand || row.source || row.shop || 'Unknown';
    if (!shops.has(name)) shops.set(name, []);
    shops.get(name).push(row);
  }
  return [...shops].map(([shop, kits]) => ({ shop, n: kits.length, spendBy: spending(kits, preferred) }))
    .sort((a, b) => b.n - a.n || a.shop.localeCompare(b.shop)).slice(0, 8);
}

// Shipping, tax and the order total share the project's currency. A new
// price must never silently change the units of those other amounts.
function canSwitchCurrency(row, kit) {
  return !Number(row.shipping) && !Number(row.tax) && (row.order_total == null ||
    (kit.orderTotal != null && kit.orderCurrency === kit.currency &&
      Number(row.order_total) === Number(kit.orderTotal)));
}

// A scan can repair imported costs only for a confirmed primary order.
// A title match alone can belong to a different account or physical copy.
function canReloadDacPrice(row, kit, currency) {
  return row.shop==='dac' && kit.shop==='dac' && kit.duplicate && !kit.extraOrder &&
    row.status!=='wishlist' && (row.order_ref || row.import_key) && canLink(row,kit) &&
    kit.orderRef && kit.key && kit.priceSource==='order' && Number.isFinite(kit.price) &&
    Number.isFinite(kit.orderTotal) && kit.orderCurrency===currency && kit.currency===currency &&
    row.price_source!=='you' && !Number(row.shipping) && !Number(row.tax);
}

/* What an order line can tell a project it already has a record for. Blanks
   only: an order history is evidence about what you bought, never a reason to
   overwrite what you have written down yourself. */
function importFills(row, k) {
  if (!row || !k) return {};
  const out = {};
  const put = (f, v) => { if (v != null && v !== '' && blank(row, f)) out[f] = v; };

  put('date_ordered', k.orderDate);
  if (k.status === 'received') put('date_received', k.orderDate);
  put('order_ref', k.orderRef);
  const fillPrice = row.price == null && k.price != null &&
    (!k.currency || k.currency === purchaseCurrency(row) || canSwitchCurrency(row, k));
  const currency = (fillPrice && k.currency) || purchaseCurrency(row);
  if ((k.orderCurrency || k.currency) === currency) put('order_total', k.orderTotal);
  put('order_items', k.orderItems);
  put('order_flag', k.flag);
  put('artist', k.artist);
  put('shape', k.shape);
  put('coverage', k.coverage);
  put('width_in', k.width_in);
  put('height_in', k.height_in);
  put('colors', k.colors);
  put('special', k.special);
  // a counted number replaces a guess; an estimate does not replace a guess
  if (k.drills != null && blank(row, 'drills') && !k.drillsEstimated) out.drills = k.drills;
  if (out.drills != null) out.drills_estimated = 0;
  if (fillPrice) {
    out.price = k.price; out.price_source = k.priceSource || 'order';
    if (k.currency) out.currency = k.currency;
  }
  if (!row.dac_handle && k.handle) { out.dac_handle = k.handle; out.shop = k.shop || 'dac'; }
  return out;
}

/* What a listing can tell a project, for the fields the project has nothing in.
   Relinking used to move the pointer and refresh the covers and no more, so a
   project linked to a listing full of detail sat there with its own blanks. It
   fills only: everything you typed is yours, and relinking is not a reason to
   lose it. */
const FROM_LISTING = ['artist', 'shape', 'coverage', 'width_in', 'height_in',
                      'colors', 'drills', 'special'];

async function fillFromListing(row) {
  if (!row.dac_handle || !row.shop) return 0;
  const cache = await catalogue();
  let listing = cache.rows.find(r => r.shop === row.shop && r.handle === row.dac_handle);
  // the page carries what the feed leaves out for some shops
  if (listing && needsSpec(listing)) listing = await specForRow(listing);
  if (!listing) return 0;
  if (listing.options) {
    const option = listing.options.find(o => o.shape === row.shape);
    listing = { ...listing, ...(option || { shape: null, width_in: null, height_in: null }) };
  }
  let filled = 0;
  for (const f of FROM_LISTING) {
    if (blank(row, f) && listing[f] != null) { row[f] = listing[f]; filled++; }
  }
  if (row.price == null && listing.price != null) {
    row.price = listing.price;
    row.price_source = 'catalogue';
    if (!row.currency && listing.currency) row.currency = listing.currency;
    filled++;
  }
  if (row.drills != null) row.drills_estimated = 0;
  return filled;
}

/* A canvas size implies roughly how many diamonds cover it, and that estimate
   was only ever applied by the order importer — so a kit added from the
   catalogue, or by hand, from a shop that publishes no count had nothing at
   all. It is marked as an estimate, and a real count replaces it. */
function estimateIfEmpty(row) {
  if (row.drills != null) return false;
  const n = estimateDrills(row.width_in, row.height_in, row.shape);
  if (n == null) return false;
  row.drills = n;
  row.drills_estimated = 1;
  return true;
}

/* Only the current percentage was ever kept, which says where a canvas is but
   nothing about when the work happened — so "diamonds placed in March" had no
   answer. Every change is recorded from now on: the percentage before and
   after, and the drill count at the time, since that can be filled in later and
   would otherwise rewrite history. Nothing can be reconstructed for work done
   before this existed. */
async function recordProgress(projectId, before, after, drills) {
  const from = Math.max(0, Math.min(100, Number(before) || 0));
  const to = Math.max(0, Math.min(100, Number(after) || 0));
  if (from === to) return;
  await idb.put('progress', {
    project_id: projectId, on: nowIso().slice(0, 10), at: nowIso(),
    from, to, drills: Number(drills) || 0
  });
}

// Backdating work should not invent a purchase or delivery. Only a live
// session resumes a hold. Historical corrections leave that choice alone.
async function startedByWorkingOnIt(projectId, live=false, on=null) {
  const row=await getProject(projectId);
  if (!row || (row.status!=='received' && !(live && row.status==='onHold'))) return;
  const today=nowIso().slice(0,10);
  if (row.status==='onHold') row.holds=applyStatus(row,'started',today).holds ?? row.holds;
  row.status='started';
  if (!row.date_started) row.date_started=on || today;
  row.updated_at=nowIso();
  await idb.put('projects',row);
  await removeFromQueue(projectId);
}

/* Hours logged before sessions existed are not thrown away: each becomes one
   session, dated as best we can, so the total survives the change. */
async function migrateHours() {
  if (await idb.get('meta', 'sessionsMigrated')) return 0;
  let made = 0;
  for (const row of await projects()) {
    const mins = Math.round((Number(row.hours) || 0) * 60);
    if (mins <= 0) continue;
    if ((await idb.byIndex('sessions', 'project_id', row.id)).length) continue;
    await idb.put('sessions', {
      project_id: row.id, minutes: mins, note: 'Logged before sessions',
      on: row.date_completed || row.date_started || (row.created_at || nowIso()).slice(0, 10),
      created_at: nowIso()
    });
    made++;
  }
  await idb.put('meta', { at: nowIso(), made }, 'sessionsMigrated');
  return made;
}

/* Covers and progress photos are written to the app's own storage through the
 * native bridge, and served back by the shell at /covers/ and /photos/. Keeping
 * them as real files (rather than blobs in IndexedDB) means the rest of the app
 * uses ordinary <img src="/covers/x.jpg"> and needs no special casing. */
const Native = () => (typeof window !== 'undefined' ? window.LogbookNative : null);

// The notification can receive several taps while the page is closed. It
// holds one cumulative split. Replacing the split (never adding it) makes
// replay safe if Android killed us between the IDB commit and the ack.
const sessionKey = t => t.session || t.project_id + '/' + t.started_at;
function timerSnapshot(t) {
  const paused = t.state === 'paused';
  const {ms,skew} = elapsed({...t,state:'paused'});
  const since = Date.parse(t.active_start || t.started_at);
  return JSON.stringify({
    session:sessionKey(t), project:t.project_id, title:t.title || 'Painting session',
    paused, ms, since:Number.isFinite(since) ? since : Date.now(),
    skew:skew || (!paused && !Number.isFinite(since)), review:!!t.review,
    limit:reviewLimit(localStorage.getItem('review-hours'))
  });
}

async function finishSession(options, split) {
  const result = await idb.finishTimer(t => {
    if (!t) return null;
    if (split) {
      if (sessionKey(t) !== split.session) return null;
      t = {...t, state:split.paused ? 'paused' : 'running', active_ms:split.ms,
        active_start:split.paused ? null : new Date(split.since).toISOString(), skew:split.skew};
      if (!split.ended) return {timer:t};
      options = {threshold:split.limit/3600000};
    }
    const at = split?.ended ?? t.ended_at ?? Date.now();
    const decision = stop(t,options,at);
    if (decision.review) return {...decision,timer:{...transition(t,'pause',at),review:true,ended_at:at}};
    return {...decision,at};
  });
  if (!result) return {alreadyStopped:true};
  if (!result.timer) {
    await recountHours(result.project_id);
    await startedByWorkingOnIt(result.project_id);
  }
  return result;
}

async function syncTimer(timer) {
  const bridge = Native();
  if (!bridge?.syncTimer) return timer;
  let ack = null;
  for (;;) {
    let pending;
    try { pending = bridge.syncTimer(timer ? timerSnapshot(timer) : null,ack); }
    catch { return timer; } // The in-app controls work without notifications.
    if (!pending) return timer;
    const split = JSON.parse(pending);
    if (!timer || split.session !== sessionKey(timer) || split.revision === ack) return timer;
    const result = await finishSession({},split);
    timer = result.timer || null;
    ack = split.revision;
  }
}

// Serialise screen and notification changes, including the acknowledgement.
let timerWrites = Promise.resolve();
function withTimer(operation) {
  const next = timerWrites.then(operation);
  timerWrites = next.catch(() => {});
  return next;
}

const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

export async function saveFile(path, blobOrBuffer) {
  const n = Native();
  if (!n) return false;
  const buf = blobOrBuffer instanceof Blob ? await blobOrBuffer.arrayBuffer() : blobOrBuffer;
  return n.save(path, toBase64(buf));
}

// The bridge already accepts base64. A new backup supplies a slice of the
// selected file, while older backups supply the same text inline.
async function restoreMedia(path, data) {
  const value = data instanceof Blob ? await data.text() : data;
  if (typeof value !== 'string' || !value || value.length > 16*1024*1024) return false;
  if (/[^A-Za-z0-9+/=\s]/.test(value)) return false;
  return !!Native()?.save(path, value);
}

/** Download a whole listing gallery; returns the local filenames. */
async function cacheGallery(key, urls, width = COVER_WIDTH, force = false) {
  const out = [];
  for (let i = 0; i < (urls || []).length; i++) {
    const f = await cacheCover(i === 0 ? key : `${key}-${i}`, urls[i], width, force);
    if (!f) return []; // never mark an incomplete gallery as full fidelity
    out.push(f);
  }
  return out;
}

async function cacheCover(key, url, width = COVER_WIDTH, force = false) {
  if (!url) return null;
  let src = width ? url : originalImage(url);
  try {
    const u = new URL(url);
    // no width at all means the original, which is the point
    if (width && u.hostname.includes('shopify')) { u.searchParams.set('width', String(width)); src = u.toString(); }
  } catch {}
  const ext = (String(url).match(/\.(png|webp|gif|jpe?g)/i) || ['.jpg'])[0].toLowerCase();
  const name = key + '-full' + COVER_FIDELITY + (ext === '.jpeg' ? '.jpg' : ext);
  const n = Native();
  /* Reuse only files from this fidelity. An explicit upgrade still refetches
     them, including any leftovers from an interrupted gallery download. */
  if (!force && n && n.exists('covers/' + name)) return name;
  try {
    const res = await fetch(via(src));
    if (!res.ok) return null;
    return (await saveFile('covers/' + name, await res.arrayBuffer())) ? name : null;
  } catch { return null; }
}

/* --------------------------------------------------------------- routing */
const q = (u, k) => u.searchParams.get(k);

let migrated = null;
export async function localApi(path, opts = {}) {
  if (!migrated) migrated = migrateHours().catch(() => 0);
  await migrated;
  const url = new URL(path, 'http://local');
  const p = url.pathname;
  const m = (opts.method || 'GET').toUpperCase();
  // NOT every body is JSON — the import posts raw CSV text. Parse only where
  // a route actually expects an object.
  const json = () => {
    if (!opts.body) return {};
    if (typeof opts.body !== 'string') return opts.body;
    try { return JSON.parse(opts.body); } catch { return {}; }
  };
  if (p === '/state' || p === '/shops') {
    const [{ per, total }, meta] = await Promise.all([summary(), idb.get('meta', 'synced')]);
    const shops = SHOPS.map(s => ({ id: s.id, name: s.name, domain: s.domain,
      kits: per[s.id] || 0, syncedAt: meta?.[s.id] || null }));
    if (p === '/shops') return shops;
    const rows = await projects();
    const counts = {};
    rows.forEach(r => counts[r.status] = (counts[r.status] || 0) + 1);
    return {
      catalogue: {
        kits: Object.values(per).reduce((a, b) => a + b, 0),
        total, syncedAt: meta?.all || null, shops
      },
      counts, total: rows.length
    };
  }

  if (p === '/prefs' && m === 'GET') {
    const pr = (await idb.get('meta', 'prefs')) || {};
    return { currency: pr.currency || 'GBP', excluded: pr.excluded || [], hints: pr.hints || {} };
  }

  if (p === '/prefs' && m === 'PATCH') {
    const prefs = (await idb.get('meta', 'prefs')) || {};
    const b = json();
    if (b.currency) prefs.currency = String(b.currency).slice(0, 3).toUpperCase();
    if (Array.isArray(b.excluded)) prefs.excluded = b.excluded;
    // a hint is shown until it has been read; the flag has to outlive the session
    if (b.hints && typeof b.hints === 'object')
      prefs.hints = { ...(prefs.hints || {}), ...b.hints };
    await idb.put('meta', prefs, 'prefs');
    return { currency: prefs.currency || 'GBP', excluded: prefs.excluded || [], hints: prefs.hints || {} };
  }

  if (p === '/catalogue/sync' && m === 'POST') {
    const want = q(url, 'shop');
    const off = ((await idb.get('meta', 'prefs')) || {}).excluded || [];
    const list = want ? [shopById(want)].filter(Boolean) : SHOPS.filter(sh => !off.includes(sh.id));
    const job = newJob('sync-' + Date.now());
    job.total = list.length;
    job.message = `Contacting ${list[0].name}…`;
    (async () => {
      const results = [], failed = [];
      const meta = (await idb.get('meta', 'synced')) || {};
      for (const shop of list) {
        try {
          const want = ((await idb.get('meta', 'prefs')) || {}).currency || 'GBP';
          results.push(await syncOne(shop, job, want));
          meta[shop.id] = nowIso();
        }
        catch (e) { failed.push({ shop: shop.name, error: e.message }); }
        job.done++;
      }
      meta.all = nowIso();
      await idb.put('meta', meta, 'synced');
      // anything restored before the catalogue existed can get its cover now
      try {
        const filled = await backfillCovers((n) => { job.message = `Fetching covers · ${n}`; });
        if (filled) job.coversFilled = filled;
      } catch { /* covers are cosmetic; never fail a sync over them */ }
      // and the sizes and diamond counts the feeds do not carry
      try {
        const spec = await backfillSpec((n) => { job.message = `Filling in details · ${n}`; });
        if (spec) job.specFilled = spec;
      } catch { /* same: a sync is not a failure for want of a drill count */ }
      job.result = { shops: results, failed };
      job.state = results.length ? 'done' : 'error';
      if (!results.length) job.error = failed.map(f => `${f.shop}: ${f.error}`).join('; ');
      const kits = results.reduce((n, r) => n + r.kits, 0);
      job.message = `${kits.toLocaleString()} kits from ${results.length} shop${results.length === 1 ? '' : 's'}`
        + (failed.length ? ` · ${failed.length} could not be reached` : '');
    })();
    return { job: job.id };
  }

  if (p.startsWith('/jobs/')) {
    const j = jobs.get(p.slice(6));
    if (!j) throw Object.assign(new Error('No such job'), { status: 404 });
    return j;
  }

  if (p === '/catalogue/facets') {
    const shop = q(url, 'shop');
    const rows = catalogueChoices((await catalogue()).rows.filter(r => r.kind === 'kit' && (!shop || r.shop === shop)));
    const priced = rows.filter(r => r.price != null).map(r => r.price);
    const edges = rows.filter(r => r.width_in && r.height_in)
                      .map(r => Math.max(r.width_in, r.height_in) * 2.54);
    const shapes = [...new Set(rows.map(r => r.shape).filter(Boolean))];
    return {
      minPrice: priced.length ? Math.floor(Math.min(...priced)) : 0,
      maxPrice: priced.length ? Math.ceil(Math.max(...priced)) : 200,
      minCm: edges.length ? Math.floor(Math.min(...edges)) : 0,
      maxCm: edges.length ? Math.ceil(Math.max(...edges)) : 200,
      shapes
    };
  }

  /* One catalogue row, for a project that has no cached cover: the picture can
     still be shown straight from the shop while the cache catches up. */
  if (p === '/catalogue/product' && m === 'GET') {
    const shop = q(url, 'shop'), handle = q(url, 'handle');
    if (!shop || !handle) return null;
    /* Every sync empties the in-memory catalogue, so reading it without building
       it first found nothing and fell through to fetching from the shop — no
       cover, no spec, and a row of the right shape with nothing in it. Rare,
       intermittent, and exactly the kind of thing that looks like the shop
       being slow. */
    const cache = await catalogue();
    const row = cache.rows.find(r => r.shop === shop && r.handle === handle);
    if (row && !row.image) await listingImages(shop, handle);   // fills the row in place
    if (row) return specForRow(row);
    /* Not in the catalogue at all — the pictures are still worth having. Same
       shape as a real row: callers read these fields straight off whatever this
       returns, and a missing key is not the same as an empty one. */
    const live = await liveImages(shop, handle);
    if (!live.length) return null;
    return {
      kind: 'kit', shop, handle, image: live[0], images: JSON.stringify(live),
      title: null, artist: null, price: null, currency: null, available: null,
      width_in: null, height_in: null, shape: null, coverage: null,
      colors: null, drills: null, special: null, variant_title: null, type: null
    };
  }

  if (p === '/catalogue/search' || p === '/catalogue/browse') {
    const shop = q(url, 'shop');
    const limit = Math.min(60, Number(q(url, 'limit')) || 30);
    const offset = Number(q(url, 'offset')) || 0;
    const shape = q(url, 'shape');
    const minCm = Number(q(url, 'minCm')) || null;
    const maxCm = Number(q(url, 'maxCm')) || null;
    const maxPrice = Number(q(url, 'maxPrice')) || null;
    const inStock = q(url, 'inStock') === '1';
    const sort = q(url, 'sort') || 'relevance';
    const edge = (r) => (r.width_in && r.height_in) ? Math.max(r.width_in, r.height_in) * 2.54 : null;

    const off = ((await idb.get('meta', 'prefs')) || {}).excluded || [];
    let rows = (await catalogue()).rows.filter(r => r.kind === 'kit'
      && (shop ? r.shop === shop : !off.includes(r.shop)));
    rows = catalogueChoices(rows);
    if (shape) rows = rows.filter(r => r.shape === shape);
    if (inStock) rows = rows.filter(r => r.available);
    if (maxPrice) rows = rows.filter(r => r.price != null && r.price <= maxPrice);
    if (minCm) rows = rows.filter(r => edge(r) != null && edge(r) >= minCm);
    if (maxCm) rows = rows.filter(r => edge(r) != null && edge(r) <= maxCm);

    const bySort = {
      name: (a, b) => a.title.localeCompare(b.title),
      price: (a, b) => (a.price ?? 1e9) - (b.price ?? 1e9),
      priceDesc: (a, b) => (b.price ?? -1) - (a.price ?? -1),
      size: (a, b) => ((b.width_in||0)*(b.height_in||0)) - ((a.width_in||0)*(a.height_in||0)),
      drills: (a, b) => (b.drills ?? -1) - (a.drills ?? -1)
    };

    if (p === '/catalogue/search') {
      const query = (q(url, 'q') || '').trim();
      const n = norm(query);
      if (n.length < 2) return [];
      // Match a pasted shop link against the local catalogue only.
      const link = query.match(/^https:\/\/([^/]+)\/products\/([\w-]+)\/?(?:[?#].*)?$/i);
      rows = link ? rows.filter(r => shopById(r.shop)?.domain === link[1].toLowerCase() && r.handle === link[2])
        : rows.filter(r => r.title_norm.includes(n) || (r.artist || '').toLowerCase().includes(n)
            || (r.listingTitle && norm(r.listingTitle).includes(n)));
      const rank = (r) => r.title_norm === n ? 0 : r.title_norm.startsWith(n) ? 1 : r.title_norm.includes(n) ? 2 : 3;
      rows.sort(bySort[sort] || ((a, b) => rank(a) - rank(b) || (b.available - a.available)
                       || a.title.length - b.title.length || a.title.localeCompare(b.title)));
    } else {
      rows = rows.filter(r => r.image);
      rows.sort(bySort[sort] || ((a, b) => (b.available - a.available) || a.title.localeCompare(b.title)));
    }
    return rows.slice(offset, offset + limit);
  }

  if ((p === '/import/preview' || p === '/import/dac-preview') && m === 'POST') {
    const scan = p === '/import/dac-preview';
    const shop = scan ? 'dac' : q(url, 'shop') || 'dac';
    const cache = await catalogue();
    if (!cache.rows.some(r => r.shop === shop))
      throw Object.assign(new Error('Sync the catalogue first so orders can be matched.'), { status: 409 });
    const rows = (await projects()).filter(r => (r.shop || 'dac') === shop);
    const existing = new Map();
    const known = new Map();
    for (const r of rows) if (r.dac_handle) known.set(norm(r.title), r.dac_handle);
    const s = shopById(shop);
    const pref = ((await idb.get('meta', 'prefs')) || {}).currency || 'GBP';
    /* A CSV arrives as text; Diamond Art Club's newer export is a spreadsheet,
       and arrives as its bytes. */
    const body = opts.body;
    const bytes = body instanceof ArrayBuffer ? new Uint8Array(body)
      : (body instanceof Uint8Array ? body : null);
    if (scan && typeof body === 'string' && body.length > 12 * 1024 * 1024)
      throw new Error('The DAC order scan was too large.');
    let input = scan ? parseDacOrders(json()) : bytes ? null : String(body);
    if (bytes && !scan) {
      if (!looksLikeXlsx(bytes))
        throw Object.assign(new Error('That file is neither a CSV nor a spreadsheet.'), { status: 400 });
      const book = await readXlsx(bytes);
      if (!isDacWorkbook(book))
        throw Object.assign(new Error('That spreadsheet is not an order export this app recognises.'), { status: 400 });
      input = parseDacWorkbook(book);
    }
    // Use the reported currency unless the painter has checked their
    // receipts and explicitly corrected the USD label for this scan.
    const reported = new Map();
    if (scan) for (const order of input.orders) {
      if (order.currency) reported.set(order.currency, (reported.get(order.currency) || 0) + 1);
    }
    const usdCount = pref !== 'USD' && reported.get('USD');
    const usePreferred = !!usdCount && q(url,'usdAs') === pref;
    if (usePreferred) for (const order of input.orders) {
      if (order.currency === 'USD') order.currency = pref;
    }
    const preview = buildPreview(catFor(shop, cache), existing, input, s ? s.name : 'Diamond Art Club', known, pref);
    if (reported.size) preview.reportedCurrencies = [...reported];
    if (usdCount) preview.usdOrders = {count:usdCount, preferred:pref, usePreferred};

    reconcile(preview.kits, rows);
    refreshCounts(preview);
    /* An order history knows things about projects you already have — when you
       ordered them above all. The import only ever created what was missing and
       skipped the rest as duplicates, so a second import could not answer the
       one question the logbook could not: when did I buy this. Every duplicate
       now says what it could fill in, and fills nothing that is not empty. */
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const k of preview.kits || []) {
      if (!k.duplicate || k.extraOrder || k.duplicateId == null) continue;
      const have = byId.get(k.duplicateId);
      k.fills = importFills(have, k);
      k.fillCount = Object.keys(k.fills || {}).length;
      /* A price already set is not blank, so the fill above will never correct
         one — and a discount applied after a kit was logged makes the logged
         figure wrong. Say so separately, and say whose figure it is: one you
         typed yourself is never replaced without being asked. */
      if (have && k.price != null && have.price != null
          && (Math.abs(Number(have.price) - Number(k.price)) >= 0.005
              || (k.currency && have.currency !== k.currency))) {
        k.priceUpdate = { from: Number(have.price), to: Number(k.price),
                          yours: have.price_source === 'you' };
        if (k.currency && k.currency !== purchaseCurrency(have)) {
          k.currencyChange = { from: purchaseCurrency(have), allowed: canSwitchCurrency(have, k) };
        }
        if (scan && canReloadDacPrice(have,k,pref))
          k.dacReload={currency:purchaseCurrency(have),total:have.order_total};
      }
    }
    const changes = (preview.kits || []).filter(k => k.priceUpdate);
    preview.summary.priceChanges = changes.filter(k => !k.priceUpdate.yours && !k.currencyChange).length;
    preview.summary.priceYours = changes.filter(k => k.priceUpdate.yours).length;
    /* A line the catalogue cannot match is not necessarily a line you do not
       own: shops retire listings, and a kit bought last May may simply not be
       sold any more. The order still knows when it was bought, and the logbook
       still has the project — so match those against the logbook by title and
       let them fill dates too. Without this an order history could not date the
       oldest kits in a collection, which are exactly the undated ones. */
    const byTitle = new Map(rows.map(r => [norm(r.title || ''), r]));
    for (const sk of preview.skipped || []) {
      const row = byTitle.get(norm(sk.title || '')) || byTitle.get(norm(sk.rawTitle || ''));
      if (!row) continue;
      sk.duplicateId = row.id;
      sk.owned = true;
      sk.fills = importFills(row, sk);
      sk.fillCount = Object.keys(sk.fills).length;
    }
    preview.summary.fillable = [...(preview.kits || []), ...(preview.skipped || [])]
      .filter(k => k.fillCount > 0).length;
    return preview;
  }

  // A manual match records only the identity of this order line. Filling in
  // missing details and changing prices remain separate choices.
  if (p === '/import/link' && m === 'POST') {
    const {id,kit,keepOrder,primaryKey} = json();
    const rows = await projects();
    const row = rows.find(r=>r.id===Number(id));
    const claimed = (key,except) => rows.some(x=>
      (x.id!==except && x.import_key===key) || extraOrders(x).some(o=>o.key===key));
    const allowed = row && kit?.key && !claimed(kit.key) && (primaryKey
      ? !keepOrder && canCombineCopies(row,kit,primaryKey) && !claimed(primaryKey,row.id)
      : keepOrder ? row.order_ref===keepOrder && canConfirmOtherOrder(row,kit) : canLink(row,kit));
    if (!allowed) throw new Error('This copy already has a different match. Review the order again.');
    if (primaryKey || keepOrder) {
      // Pin the original line even if it was only inferred in this scan.
      if (primaryKey) row.import_key=primaryKey;
      row.extra_orders=[...extraOrders(row),{key:kit.key,ref:kit.orderRef}];
    } else row.import_key=kit.key;
    row.updated_at=nowIso();
    await idb.put('projects',row);
    return {id:row.id,title:row.title,status:row.status};
  }

  if (p === '/import/unlink-extra' && m === 'POST') {
    const {id,key}=json();
    const row=await getProject(Number(id));
    if (!row || !extraOrders(row).some(o=>o.key===key)) throw new Error('Review the order again.');
    row.extra_orders=extraOrders(row).filter(o=>o.key!==key);
    row.updated_at=nowIso();
    await idb.put('projects',row);
    return {ok:true};
  }

  /* Correcting a price is its own decision, kept apart from the blanks-only
     fill so that saying yes to one is never quietly saying yes to the other. */
  if (p === '/import/prices' && m === 'POST') {
    const { kits = [], confirmCurrency, reloadCurrency } = json();
    const preferred = reloadCurrency && ((await idb.get('meta','prefs'))?.currency || 'GBP');
    let updated = 0, kept = 0;
    for (const k of kits) {
      if (!k.priceUpdate) continue;
      const row = await getProject(Number(k.duplicateId));
      if (!row || k.extraOrder || extraOrders(row).some(o=>o.key===k.key)) continue;
      if (row.price_source === 'you' || row.price == null || Number(row.price) !== k.priceUpdate.from) {
        kept++; continue;
      }
      if (reloadCurrency) {
        if (reloadCurrency!==preferred || !canReloadDacPrice(row,k,preferred) ||
            k.dacReload?.currency!==purchaseCurrency(row) || k.dacReload.total!==row.order_total) {
          kept++; continue;
        }
        row.order_total=k.orderTotal;
      } else if (k.currencyChange || (k.currency && purchaseCurrency(row) !== k.currency)) {
        if (kits.length !== 1 || !k.key || confirmCurrency !== k.key ||
            k.currencyChange?.from !== purchaseCurrency(row) || !canSwitchCurrency(row, k)) {
          kept++; continue;
        }
      }
      if (k.price == null || (Math.abs(Number(row.price) - Number(k.price)) < 0.005
          && (!k.currency || row.currency === k.currency))) continue;
      row.price = Number(k.price);
      row.price_source = k.priceSource || 'order';
      if (k.currency) row.currency = k.currency;
      row.updated_at = nowIso();
      await idb.put('projects', row);
      updated++;
    }
    return { updated, kept };
  }

  if (p === '/import/fill' && m === 'POST') {
    const kits = json().kits || [];
    let filled = 0, fields = 0;
    for (const k of kits) {
      const row = await getProject(Number(k.duplicateId));
      if (!row || k.extraOrder || extraOrders(row).some(o=>o.key===k.key)) continue;
      const patch = importFills(row, k);
      const keys = Object.keys(patch);
      if (!keys.length) continue;
      Object.assign(row, patch);
      estimateIfEmpty(row);
      row.updated_at = nowIso();
      await idb.put('projects', row);
      filled++; fields += keys.length;
    }
    return { filled, fields };
  }

  if (p === '/import/commit' && m === 'POST') {
    const kits = json().kits || [];
    const job = newJob('import-' + Date.now());
    job.total = kits.length;
    (async () => {
      try {
        let i = 0, inserted = 0;
        for (const k of kits) {
          const g = await cacheGallery(`${k.shop || 'dac'}-${k.handle || 'kit-' + i}`,
            (k.images && k.images.length) ? k.images : [k.cover]);
          k.coverFile = g[0] || null;
          k.coverFiles = g;
          job.done = ++i;
          job.message = `Fetching covers · ${i} of ${kits.length}`;
        }
        const seen = new Set((await projects()).flatMap(r=>[r.import_key,...extraOrders(r).map(o=>o.key)]).filter(Boolean));
        const ts = nowIso();
        for (const k of kits) {
          const key = k.key;
          if (!key || k.duplicate || seen.has(key)) continue;
          seen.add(key);
          await idb.put('projects', {
            import_key:key, title: k.title, artist: k.artist ?? null, status: k.status || 'notReceived',
            shape: k.shape ?? null, coverage: k.coverage ?? null,
            width_in: k.width_in ?? null, height_in: k.height_in ?? null,
            colors: k.colors ?? null, drills: k.drills ?? null,
            drills_estimated: k.drillsEstimated ?? 0, special: k.special ?? null,
            brand: k.shopName || null, source: k.shopName || null, currency: k.currency || 'GBP',
            date_ordered: k.orderDate ?? null,
            date_received: k.status === 'received' ? k.orderDate ?? null : null,
            date_started: null, date_completed: null,
            order_ref: k.orderRef ?? null, order_total: k.orderTotal ?? null,
            order_items: k.orderItems ?? null, order_flag: k.flag ?? null,
            dac_handle: k.handle ?? null, shop: k.shop ?? 'dac', cover: k.coverFile ?? null,
            covers: (k.coverFiles && k.coverFiles.length > 1) ? JSON.stringify(k.coverFiles) : null,
            price: k.price ?? null, price_source: k.priceSource ?? null,
            shipping: null, tax: null, sold_price: null, hours: 0, progress: 0, notes: null,
            created_at: ts, updated_at: ts
          });
          inserted++;
        }
        job.result = { inserted, skipped: kits.length - inserted };
        job.state = 'done';
        job.message = `${inserted} projects added`;
      } catch (e) { job.state = 'error'; job.error = e.message; }
    })();
    return { job: job.id };
  }

  // Membership changes must not overwrite a different project's plans.
  const member = p.match(/^\/queue\/(\d+)$/);
  if (member && (m === 'PUT' || m === 'DELETE')) {
    const id = Number(member[1]);
    return eligibleQueue([id], (items, rows) => {
      if (m === 'DELETE') return items.filter(entry => entry.id !== id);
      if (!available(rows.get(id))) throw new Error('Only unstarted kits marked “Not received” or “Received, not started” can be queued.');
      if (items.some(entry => entry.id === id)) return items;
      return [...items, { id, earliest: '', deadline: '' }];
    });
  }

  if (p === '/queue') {
    if (m === 'GET') return eligibleQueue();
    const incoming = json().items;
    const ids = incoming.map(x => x?.id).filter(Number.isInteger);
    return eligibleQueue(ids, (_, rows) => {
      const allowed = new Map(ids.filter(id => available(rows.get(id))).map(id => [id, id]));
      return mergeQueue([], incoming, allowed);
    });
  }

  if (p === '/spares') {
    if (m === 'GET') return await idb.get('meta','spares') || emptyStock;
    const op = json();
    if (op.row?.project_id && !await getProject(op.row.project_id)) throw new Error('Unknown project.');
    return idb.updateMeta('spares', (state=emptyStock)=>adjust(state,op));
  }

  if (p === '/tags') {
    const tags = await getTags();
    if (m === 'GET') return tags;
    const {id,name} = json();
    const target = tags.find(t=>t.id === id);
    if (id && !target) throw new Error('Tag no longer exists.');
    if (m === 'DELETE' && target) {
      for (const r of await projects()) {
        if (!r.tags?.includes(id)) continue;
        r.tags = r.tags.filter(x=>x!==id);
        await idb.put('projects',r);
      }
      tags.splice(tags.indexOf(target),1);
    } else {
      if (!label(name) || tags.some(t=>t!==target && tagKey(t.name)===tagKey(name)))
        throw new Error('Enter a unique tag name.');
      if (target) target.name = label(name);
      else tags.push({id:crypto.randomUUID(),name:label(name)});
    }
    await idb.put('meta',tags,'tags-v1');
    return tags;
  }

  if (p === '/projects' && m === 'GET') {
    let rows = await projects();
    const status = q(url, 'status'), qq = (q(url, 'q') || '').toLowerCase();
    if (status && status !== 'all') rows = rows.filter(r => r.status === status);
    if (qq) rows = rows.filter(r => r.title.toLowerCase().includes(qq) || (r.artist || '').toLowerCase().includes(qq));
    const sort = q(url, 'sort') || 'added';
    const cmp = {
      added: (a, b) => b.id - a.id,
      name: (a, b) => a.title.localeCompare(b.title),
      drills: (a, b) => (b.drills || 0) - (a.drills || 0),
      size: (a, b) => ((b.width_in || 0) * (b.height_in || 0)) - ((a.width_in || 0) * (a.height_in || 0)),
      progress: (a, b) => (b.progress || 0) - (a.progress || 0)
    }[sort] || ((a, b) => b.id - a.id);
    // The queue only needs the project fields, without palette analysis.
    if (q(url, 'light') === '1') return rows.sort(cmp);
    /* Whether a kit's pictures are the small ones is a storage question, and the
       answer rather than the fidelity number is what the logbook needs — so it
       travels with the row and nothing outside has to know what level we are on. */
    const colours = await colourFacts(rows);
    return rows.sort(cmp).map(r => ({ ...r, pics_small: needsHifi(r), colour: colours.get(r.id) || null }));
  }

  if (p === '/projects' && m === 'POST') {
    const body = json();
    if (!body.title || !String(body.title).trim()) throw Object.assign(new Error('A project name is required.'), { status: 400 });
    if (body.dac_handle && body.shop && !body.cover) {
      const cache = await catalogue();
      const c = cache.rows.find(r => r.shop === body.shop && r.handle === body.dac_handle);
      if (c && c.image) {
        const urls = Array.isArray(c.images) ? c.images
          : (() => { try { return JSON.parse(c.images || '[]'); } catch { return []; } })();
        const g = await cacheGallery(`${body.shop}-${body.dac_handle}`, urls.length ? urls : [c.image]);
        body.cover = g[0] || null;
        if (g.length > 1) body.covers = JSON.stringify(g);
        if (g.length) body.cover_hifi = COVER_FIDELITY;
      }
    }
    const ts = nowIso();
    const row = { created_at: ts, updated_at: ts, hours: 0, progress: 0 };
    for (const f of PROJECT_FIELDS) if (body[f] !== undefined) row[f] = body[f];
    if (!isTransfer(row.status) && row.status !== 'wishlist' && row.sold_price != null && row.sold_price !== '')
      row.status = 'destashed';
    if (row.sold_price!=null && !('sale_currency' in body)) row.sale_currency=row.currency||null;
    if (row.grid) row.progress = gridProgress(row.grid);
    recordStart(row,ts.slice(0,10));
    /* The rule that a status implies its earlier dates ran when a status was
       CHANGED and not when a project was created, so anything added from the
       catalogue kept the default status and arrived with no dates at all. Those
       projects then belonged to no month, and the year never added up to All
       time. Dates you supplied yourself are left exactly as they are. */
    if (row.status) {
      const implied = applyStatus(row, row.status, ts.slice(0, 10));
      // fill only. applyStatus also CLEARS the dates a status has moved back
      // past, which is right when you change one and wrong when you state one:
      // a completion date given at creation is a fact, not a leftover.
      for (const [k, v] of Object.entries(implied))
        if (k.startsWith('date_') && v && !row[k]) row[k] = v;
    }
    if (Number(row.progress) >= 100 && row.status !== 'completed' && row.status !== 'abandoned' && !isTransfer(row.status)) {
      row.status = 'completed';
      if (!row.date_completed) row.date_completed = ts.slice(0, 10);
    }
    try { await fillFromListing(row); } catch { /* offline: what was typed still saves */ }
    estimateIfEmpty(row);
    const id = await idb.put('projects', row);
    if (Number(row.progress) > 0) await recordProgress(id, 0, row.progress, row.drills);
    return withPhotos(await getProject(id));
  }

  if (p === '/pace' && m === 'GET') {
    const rows = await projects();
    const samples = paceSamples(rows, await idb.all('sessions'), await idb.all('progress'));
    const id = Number(url.searchParams.get('id'));
    return Object.fromEntries(rows.filter(r => !id || r.id === id).map(r => [r.id, pace(r, samples)]));
  }

  const pm = p.match(/^\/projects\/(\d+)$/);
  if (pm) {
    const id = Number(pm[1]);
    const row = await getProject(id);
    if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
    if (m === 'GET') return withPhotos(row);
    if (m === 'PATCH') {
      const body = json();
      const was = Number(row.progress) || 0;
      if (body.grid) {
        body.grid.previous = row.grid?.previous ?? was;
        body.progress = gridProgress(body.grid);
      } else if (row.grid && body.grid !== null && 'progress' in body && Number(body.progress) !== was) {
        throw new Error('Switch to percentage tracking first.');
      }
      const wasStatus = row.status;
      if (body.status && body.status!==wasStatus && Number(body.progress ?? row.progress)>0) {
        if (body.status==='received' && was>0)
          throw new Error('This painting has progress. Reset it to 0% before choosing Received, not started.');
        if (was>=100 && Number(body.progress ?? row.progress)>=100 &&
            ['started','onHold','wishlist','notReceived'].includes(body.status))
          throw new Error('This painting is at 100%. Lower its progress first to reopen it.');
      }
      if (!body.status && body.sold_price != null && body.sold_price !== '' && row.status !== 'wishlist')
        body.status = 'destashed';
      if (body.status && body.status !== wasStatus) {
        const changes = applyStatus(row, body.status, nowIso().slice(0, 10));
        for (const field of ['date_destashed', 'date_gifted'])
          if (!(field in body) && field in changes) body[field] = changes[field];
      }
      if (body.sold_price!=null && body.sold_price!==row.sold_price && !('sale_currency' in body))
        body.sale_currency=row.sale_currency||body.currency||row.currency||null;
      const wasPrice = row.price ?? null;
      // pointing a project at a different listing makes the old pictures wrong;
      // a cover you chose yourself is yours and survives the relink
      const relinked = 'dac_handle' in body && (body.dac_handle || null) !== (row.dac_handle || null);
      for (const f of PROJECT_FIELDS) if (f in body) row[f] = body[f];
      if (relinked && !isOwnCover(row.cover)) { row.cover = null; row.covers = null; }
      if (relinked) {
        try {
          await catalogue();
          const g = await listingCovers(row);
          if (g.length) {
            const own = isOwnCover(row.cover) ? [row.cover] : [];
            row.cover = own[0] || g[0];
            row.covers = JSON.stringify([...own, ...g]);
            row.cover_hifi = COVER_FIDELITY;
          }
          await fillFromListing(row);
        } catch { /* covers are cosmetic; never fail a save over them */ }
      }
      /* Moving a kit along — onto the board, off it, finished — is when you
         actually look at the picture, so that is the moment to go and get a
         sharp one for anything still carrying a thumbnail. */
      if (!relinked && row.status !== wasStatus && needsHifi(row)) {
        try { await catalogue(); await hifiCovers(row); }
        catch { /* covers are cosmetic; never fail a save over them */ }
      }
      /* Whose figure a price is decides whether an import may ever replace it,
         so the rule cannot live only in the form: a price changed through any
         route, without saying where it came from, is yours. */
      if ('price' in body && !('price_source' in body)
          && (body.price ?? null) !== (wasPrice ?? null)) {
        row.price_source = row.price == null ? null : 'you';
      }
      // a size with no count is still worth an estimate, however it got here
      estimateIfEmpty(row);
      if ('progress' in body && row.progress!==was) recordStart(row,nowIso().slice(0,10));
      /* Finishing a canvas means the same thing wherever it is said. The slider
         on the project page enforced it and the form did not, so the form could
         leave a project at 100% and still Started with no completion date. The
         rule belongs here, where every route passes through. */
      if (Number(row.progress) >= 100 && row.status !== 'completed' && row.status !== 'abandoned' && !isTransfer(row.status)) {
        row.status = 'completed';
        if (!row.date_completed) row.date_completed = nowIso().slice(0, 10);
      }
      if (row.status!==wasStatus && row.status!=='started' && (await idb.get('meta','timer'))?.project_id===id)
        throw new Error('Stop or discard the current session before changing this status.');
      row.updated_at = nowIso();
      await idb.put('projects', row);
      if (!available(row) && (row.status !== wasStatus || row.progress !== was)) await removeFromQueue(id);
      if ('progress' in body || row.progress !== was) await recordProgress(id, was, row.progress, row.drills);
      return withPhotos(row);
    }
    if (m === 'DELETE') {
      for (const ph of await idb.byIndex('photos', 'project_id', id)) {
        Native()?.remove('photos/' + ph.file);
        await idb.del('photos', ph.id);
      }
      /* Sessions went with the photos from here on. They used to be left
         behind, which nothing noticed while hours were only ever read off one
         project at a time — but the summary adds them all up, and hours worked
         on a canvas you deleted are not hours you worked. */
      for (const x of await idb.byIndex('sessions', 'project_id', id)) await idb.del('sessions', x.id);
      for (const x of await idb.byIndex('progress', 'project_id', id)) await idb.del('progress', x.id);
      await removeFromQueue(id);
      await idb.updateMeta('spares',(s=emptyStock)=>({...s,revision:s.revision+1,rows:s.rows
        .filter(r=>r.kind!=='need' || r.project_id!==id)
        .map(r=>r.project_id===id ? {...r,project_id:null} : r)}));
      await withTimer(async () => {
        if ((await idb.get('meta','timer'))?.project_id !== id) return;
        await idb.del('meta','timer');
        await syncTimer(null);
      });
      await idb.del('projects', id);
      // a kit picked into a challenge by hand goes with it, or the count is wrong
      const challenges = (await idb.get('meta', 'challenges')) || [];
      if (challenges.some((c) => (c.picks || []).includes(id))) {
        await idb.put('meta', challenges.map((c) => ({ ...c, picks: (c.picks || []).filter((x) => x !== id) })), 'challenges');
      }
      return { ok: true };
    }
  }

  /* ---------------------------------------------------- drill legends
     Borrowed from a Diamond Art Club account: see core/dacsync.js. Nothing
     here ever writes a status, date or anything else back onto a project —
     the logbook is the source of truth, and statuses only ever travel OUT, to
     describe a kit when it is first added to the DAC account. */
  /* Every colour list, for the backup. They came from DAC one kit at a time
     over an evening, so they are worth carrying rather than fetching again. */
  if (p === '/legends' && m === 'GET') return (await idb.get('meta', 'legends')) || {};

  /* DAC's own drill list: the colours and names behind the codes. */
  if (p === '/drills' && m === 'GET') return (await idb.get('meta', 'drills')) || {};

  const lg = p.match(/^\/projects\/(\d+)\/legend$/);
  if (lg && ['PUT','DELETE'].includes(m)) {
    const row = await getProject(Number(lg[1]));
    if (!row) throw new Error('Unknown kit.');
    if (m==='DELETE') delete row.local_legend;
    else {
      if (!json().confirmed) throw new Error('Review every colour first.');
      row.local_legend = {version:1,source:'manual',confirmed:true,at:nowIso(),codes:readLegend(json().text)};
    }
    await idb.put('projects',row);
    return {ok:true};
  }
  if (lg && m === 'GET') {
    const row = await getProject(Number(lg[1]));
    if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
    const v = await variantOf(row);
    const all = (await idb.get('meta', 'legends')) || {};
    const mine = row.local_legend || (v && all[v] ? all[v] : null);
    if (!mine) return { variant: v, colours: [], at: null, shape: null, named: 0 };

    /* Each drill filled out with what is known about it: DAC's own name and
       colour where a sync fetched its drill list, which kind of drill the code
       says it is, and how many of your other kits hold it. */
    const known = (await idb.get('meta', 'drills')) || {};
    const shared = new Map();
    for (const other of await projects()) {
      const ov = await variantOf(other);
      if (other.id===row.id || !hasKit(other)) continue;
      for (const c of other.local_legend?.codes || (ov && all[ov]?.codes) || []) shared.set(c.code, (shared.get(c.code) || 0) + 1);
    }
    const colours = mine.codes.slice().sort(byDrill).map((c) => {
      const k = row.local_legend ? {} : known[c.code] || {};
      return { ...c, code: c.code, name: c.name || k.name || null, hex: c.hex || k.hex || null,
               finish: c.finish || null, kind: drillKind(c.code, c.finish), count: c.count ?? null,
               others: shared.get(c.code) || 0 };
    });
    return { variant: v, colours, source:mine.source, at: mine.at, shape: mine.shape || null, totalDrills: mine.totalDrills ?? null,
             named: colours.filter((c) => c.hex).length };
  }

  const cv = p.match(/^\/projects\/(\d+)\/cover$/);
  if (cv) {
    const id = Number(cv[1]);
    const row = await getProject(id);
    if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
    const previous = row.cover;
    const gallery = (() => { try { return JSON.parse(row.covers || '[]'); } catch { return []; } })();

    if (m === 'POST') {
      const file = json().photo;
      const mine = await idb.byIndex('photos', 'project_id', id);
      if (!file || !mine.some(x => x.file === file))
        throw Object.assign(new Error('That photo is not on this project.'), { status: 400 });
      const res = await fetch('/photos/' + encodeURIComponent(file));
      if (!res.ok) throw Object.assign(new Error('Could not read that photo.'), { status: 500 });
      const ext = (String(file).match(/\.[a-z0-9]+$/i) || ['.jpg'])[0];
      const name = `own-${id}-${Date.now()}-${Math.floor(Math.random() * 1e6)}${ext}`;
      if (!await saveFile('covers/' + name, await res.arrayBuffer()))
        throw Object.assign(new Error('Could not save that cover.'), { status: 500 });
      // the listing's pictures stay in the carousel behind your own
      const rest = gallery.filter(f => !isOwnCover(f));
      row.cover = name;
      row.covers = JSON.stringify([name, ...rest]);
      if (isOwnCover(previous) && previous !== name) Native()?.remove('covers/' + previous);
      row.updated_at = nowIso();
      await idb.put('projects', row);
      return withPhotos(row);
    }

    if (m === 'DELETE') {
      for (const f of gallery.filter(isOwnCover)) Native()?.remove('covers/' + f);
      if (isOwnCover(previous)) Native()?.remove('covers/' + previous);
      row.cover = null; row.covers = null;
      try {
        await catalogue();
        const g = await listingCovers(row);
        if (g.length) { row.cover = g[0]; row.covers = g.length > 1 ? JSON.stringify(g) : null; }
      } catch { /* leaving it blank is recoverable; the next sync backfills it */ }
      row.updated_at = nowIso();
      await idb.put('projects', row);
      return withPhotos(row);
    }
  }

  const ph = p.match(/^\/projects\/(\d+)\/photos$/);
  if (ph && m === 'POST') {
    const id = Number(ph[1]);
    const ts = nowIso();
    const type = (opts.headers && opts.headers['Content-Type']) || 'image/jpeg';
    const ext = { 'image/png': '.png', 'image/webp': '.webp' }[type] || '.jpg';
    const file = `p${id}-${Date.now()}-${Math.floor(Math.random() * 1e6)}${ext}`;
    if (!await saveFile('photos/' + file, opts.body))
      throw Object.assign(new Error('Could not save that photo.'), { status: 500 });
    const pid = await idb.put('photos', { project_id: id, file, taken_at: ts.slice(0, 10), created_at: ts });
    return { id: pid, file };
  }

  /* Holds are opened and closed by the status moving, but they are also just
     facts about the past, and the past sometimes needs correcting by hand. */
  const holdAdd = p.match(/^\/projects\/(\d+)\/holds$/);
  if (holdAdd && m === 'POST') {
    const id = Number(holdAdd[1]);
    const row = await getProject(id);
    if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
    const b = json();
    const held = String(b.held || '').slice(0, 10);
    const restarted = b.restarted ? String(b.restarted).slice(0, 10) : null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(held))
      throw Object.assign(new Error('When did you put it down?'), { status: 400 });
    if (restarted && restarted < held)
      throw Object.assign(new Error('It cannot be picked up before it was put down.'), { status: 400 });
    const list = parseHolds(row);
    if (!restarted && isTransfer(row.status)) throw new Error('Use a restart date for a past hold.');
    if (!restarted && list.some(x => !x.restarted))
      throw Object.assign(new Error('It is already on hold.'), { status: 400 });
    list.push({ held, restarted });
    list.sort((a, b2) => String(a.held).localeCompare(String(b2.held)));
    row.holds = JSON.stringify(list);
    if (!restarted) row.status = 'onHold';       // an open period is what being on hold means
    row.updated_at = nowIso();
    await idb.put('projects', row);
    if (!restarted) await removeFromQueue(id);
    return withPhotos(row);
  }

  const holdDel = p.match(/^\/projects\/(\d+)\/holds\/(\d+)$/);
  if (holdDel && m === 'DELETE') {
    const id = Number(holdDel[1]);
    const row = await getProject(id);
    if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
    const list = parseHolds(row);
    const i = Number(holdDel[2]);
    if (i < 0 || i >= list.length) throw Object.assign(new Error('No such hold.'), { status: 404 });
    const wasOpen = !list[i].restarted;
    list.splice(i, 1);
    row.holds = list.length ? JSON.stringify(list) : null;
    // deleting the hold it is on leaves it on hold with nothing to show for it
    if (wasOpen && row.status === 'onHold') row.status = row.date_started ? 'started' : 'received';
    row.updated_at = nowIso();
    await idb.put('projects', row);
    if (wasOpen) await removeFromQueue(id);
    return withPhotos(row);
  }

  const sess = p.match(/^\/projects\/(\d+)\/sessions$/);
  if (sess && m === 'POST') {
    const id = Number(sess[1]);
    if (!await getProject(id)) throw Object.assign(new Error('Not found'), { status: 404 });
    const b = json();
    const minutes = Math.round(Number(b.minutes) || 0);
    if (minutes <= 0) throw Object.assign(new Error('How long was the session?'), { status: 400 });
    if (minutes > 24 * 60) throw Object.assign(new Error('That is more than a day.'), { status: 400 });
    const sid = await idb.put('sessions', {
      project_id: id, minutes,
      on: (b.on || nowIso().slice(0, 10)).slice(0, 10),
      note: b.note ? String(b.note).slice(0, 200) : null,
      created_at: nowIso()
    });
    await recountHours(id);
    await startedByWorkingOnIt(id,false,(b.on||nowIso()).slice(0,10));
    return { id: sid, hours: (await getProject(id)).hours };
  }

  const ds = p.match(/^\/sessions\/(\d+)$/);
  if (ds && m === 'PATCH') {
    const row=await idb.get('sessions',Number(ds[1]));
    const minutes=Number(json().minutes);
    if (!row || !Number.isSafeInteger(minutes) || minutes<1) throw new Error('Enter positive whole minutes.');
    await idb.put('sessions',{...row,minutes});
    await recountHours(row.project_id);
    return {ok:true};
  }
  if (ds && m === 'DELETE') {
    const row = await idb.get('sessions', Number(ds[1]));
    if (row) { await idb.del('sessions', row.id); await recountHours(row.project_id); }
    return { ok: true };
  }

  /* ------------------------------------------------------------ challenges
     A handful of small records, so they live together under one meta key
     rather than in a store of their own. Where each kit stands is never kept:
     it is worked out here, on every read, from the projects, the sessions and
     the progress history — see core/challenges.js. */
  if (p === '/challenges' || p.startsWith('/challenges/')) {
    const all = async () => (await idb.get('meta', 'challenges')) || [];
    const tagNames = new Map((await getTags()).map(t=>[t.id,t.name]));
    const shopName = (f, v) => f === 'tags' ? tagNames.get(v) || 'Removed tag' : (f === 'shop' ? (shopById(v) || {}).name || v : v);
    /* What a screen needs to draw one: the rule in words, and the ids of the
       kits in each section. Ids rather than rows — the logbook already has
       the rows, with their covers. */
    const shaped = async (list) => {
      if (!list.length) return [];
      const rows = await projects();
      const [sessions, progress] = await Promise.all([idb.all('sessions'), idb.all('progress')]);
      const days = activityDays(rows, sessions, progress);
      return list.map((c) => {
        const r = evaluateChallenge(c, rows, days);
        return { ...c, summary: describeChallenge(c, shopName), complete: isComplete(r, normaliseChallenge(c).target),
                 sections: { eligible: r.eligible.map((x) => x.id), going: r.going.map((x) => x.id),
                             done: r.done.map((x) => x.id) } };
      });
    };
    const named = (body) => {
      const c = normaliseChallenge(body);
      if (!c.name) throw Object.assign(new Error('Enter a name for the challenge.'), { status: 400 });
      return c;
    };

    if (p === '/challenges' && m === 'GET') return shaped(await all());
    // a draft that has not been saved: the builder shows what it would hold
    if (p === '/challenges/preview' && m === 'POST') return (await shaped([normaliseChallenge(json())]))[0];
    if (p === '/challenges' && m === 'POST') {
      const list = await all();
      const c = { ...named(json()), id: list.reduce((n, x) => Math.max(n, x.id), 0) + 1, created_at: nowIso() };
      await idb.put('meta', [...list, c], 'challenges');
      return (await shaped([c]))[0];
    }
    const one = p.match(/^\/challenges\/(\d+)$/);
    if (one) {
      const id = Number(one[1]);
      const list = await all();
      const mine = list.find((c) => c.id === id);
      if (!mine) throw Object.assign(new Error('Challenge not found.'), { status: 404 });
      if (m === 'GET') return (await shaped([mine]))[0];
      if (m === 'PATCH') {
        const next = { ...named(json()), id, created_at: mine.created_at, updated_at: nowIso() };
        await idb.put('meta', list.map((c) => (c.id === id ? next : c)), 'challenges');
        return (await shaped([next]))[0];
      }
      if (m === 'DELETE') {
        await idb.put('meta', list.filter((c) => c.id !== id), 'challenges');
        return { ok: true };
      }
    }
  }

  /* One timer at a time, kept in meta rather than on the project: it is a thing
     the app is doing, not a fact about the painting, and it has to survive the
     app being closed mid-session. */
  if (['/timer','/timer/pause','/timer/resume','/timer/stop'].includes(p)) return withTimer(async () => {
    const current = await syncTimer(await idb.get('meta','timer') || null);
    if (p === '/timer/pause' || p === '/timer/resume') {
      const timer = await idb.updateMeta('timer', t => transition(t,p.split('/').pop()));
      return syncTimer(timer);
    }
    if (p === '/timer/stop' && m === 'POST') {
      const done = await finishSession(json());
      await syncTimer(done.timer || null);
      return done;
    }
    if (p !== '/timer') throw new Error('Unknown timer action.');
    if (m === 'GET') return current;
    if (m === 'DELETE') {
      await idb.del('meta','timer');
      await syncTimer(null);
      return {ok:true};
    }
    if (m === 'POST') {
      const id = Number(json().project_id);
      const row = await getProject(id);
      if (!row) throw Object.assign(new Error('Not found'), {status:404});
      if (!canTime(row.status)) throw new Error('Only a received, started or held painting can be timed.');
      const timer = await idb.updateMeta('timer', running => {
        if (running) throw new Error('Stop the timer on '+running.title+' first.');
        const start = nowIso();
        return {session:crypto.randomUUID(),project_id:id,title:row.title,started_at:start,
          state:'running',active_ms:0,active_start:start};
      });
      await startedByWorkingOnIt(id,true);
      return syncTimer(timer);
    }
  });

  const dp = p.match(/^\/photos\/(\d+)$/);
  if (dp && m === 'DELETE') {
    const row = await idb.get('photos', Number(dp[1]));
    if (row) { Native()?.remove('photos/' + row.file); await idb.del('photos', row.id); }
    return { ok: true };
  }

  if (p === '/backup/ids' && m==='POST') return idb.ensureBackupIds();

  if (p === '/restore' && m === 'POST') {
    const data = json();
    if (!data || !Array.isArray(data.projects))
      throw Object.assign(new Error('That is not a logbook backup.'), { status: 400 });

    const plan=planRestore(await projects(),data.projects);
    const ambiguous=[...plan.values()].filter(x=>x.ambiguous).map(x=>x.source.title);
    const {tags,ids:tagMap} = mergeTags(await getTags(),Array.isArray(data.tags) ? data.tags : []);
    await idb.put('meta',tags,'tags-v1');
    // Map EVERY backed-up project to a local id — including ones already here.
    // Only mapping the newly added ones silently dropped their photos.
    const idMap = new Map();
    let added = 0;
    /* A restore is also how corrections travel from the other build into this
       one, so a project that is already here gets UPDATED rather than skipped.
       Only fields the backup actually has a value for are touched, and your own
       progress, hours and notes are never overwritten. */
    // `hours` is derived from sessions now, so a backup's copy must not win
    const KEEP_MINE = new Set(['progress', 'grid', 'hours', 'notes', 'sold_price', 'id', 'created_at']);
    let updated = 0, fieldsChanged = 0;
    for (const source of data.projects) {
      const row = { ...currentProject(source) };
      if ('tags' in row) row.tags = (Array.isArray(row.tags) ? row.tags : []).map(x=>tagMap.get(x)).filter(Boolean);
      const {id,legacyKey}=plan.get(row.id);
      if (legacyKey) row.legacy_key=legacyKey;
      if (id!=null) {
        idMap.set(row.id, id);
        const mine = await getProject(id);
        if (mine) {
          let touched = false;
          if (mine.backup_id) delete row.backup_id;
          if (mine.import_key) delete row.import_key;
          if (mine.extra_orders) delete row.extra_orders;
          if (mine.legacy_key) delete row.legacy_key;
          if (mine.title && ((source.backup_id && mine.backup_id===source.backup_id) || (legacyKey && mine.legacy_key===legacyKey))) delete row.title;
          if (row.tags) {
            row.tags = [...new Set([...(mine.tags || []), ...row.tags])];
            if (row.tags.length === (mine.tags || []).length) delete row.tags;
          }
          // A plan from an earlier backup must not rewind work and requeue it.
          if (available(row) && (['started','onHold','completed','abandoned'].includes(mine.status) ||
              (mine.status==='received' && row.status==='notReceived')))
            delete row.status;
          // A stale backup must not bring a transferred kit back into the stash.
          if (isTransfer(mine.status)) {
            for (const f of ['status','date_destashed','date_gifted','disposition','disposition_on','disposition_note','sale_currency'])
              delete row[f];
          } else if (row.status === 'destashed' && mine.sold_price == null && row.sold_price != null) {
            mine.sold_price = row.sold_price;
          }
          if (mine.local_legend) delete row.local_legend;
          if (mine.location) delete row.location;
          for (const [f, v] of Object.entries(row)) {
            // `cover` and `covers` name files on the machine the backup came
            // from. Taking them produces a carousel of broken images — six
            // dots, one picture — so they are re-fetched here instead.
            if (KEEP_MINE.has(f) || f === 'cover' || f === 'covers') continue;
            if (v == null || v === '') continue;
            if (mine[f] === v) continue;
            mine[f] = v; touched = true; fieldsChanged++;
          }
          if (touched) { mine.updated_at = nowIso(); await idb.put('projects', mine); updated++; }
        }
        continue;
      }
      const copy = { ...row };
      delete copy.id;
      if (copy.grid) {
        try { copy.progress = gridProgress(copy.grid); }
        catch { delete copy.grid; } // retain the backup percentage if geometry is unreadable
      }
      // The filenames in the backup belong to the machine it came from; this
      // app stores covers under its own name. Keeping them produced broken
      // images, so drop both and re-fetch below.
      delete copy.cover;
      delete copy.covers;
      const newId = await idb.put('projects', copy);
      idMap.set(row.id, newId);
      added++;
    }

    const plans = Array.isArray(data.queue) ? data.queue : [];
    const candidates = plans.map(x => idMap.get(x?.id)).filter(Boolean);
    await eligibleQueue(candidates, (list, rows) => {
      const allowed = new Map();
      for (const x of plans) {
        const id = idMap.get(x?.id);
        if (available(rows.get(id))) allowed.set(x.id, id);
      }
      return mergeQueue(list, plans, allowed);
    });
    if (Array.isArray(data.spares?.rows))
      await idb.updateMeta('spares',(s=emptyStock)=>mergeStock(s,data.spares.rows,idMap,data.spares.deletedIds));

    let sessionsAdded = 0;
    const byProject=new Map();
    for (const se of data.sessions || []) {
      const pid=idMap.get(se.project_id);
      if (!pid || !se.minutes) continue;
      if (!byProject.has(pid)) byProject.set(pid,[]);
      byProject.get(pid).push(se);
    }
    for (const pid of idMap.values()) {
      const local=await idb.byIndex('sessions','project_id',pid);
      for (const se of missingSessions(local,byProject.get(pid)||[])) {
        await idb.put('sessions',{project_id:pid,minutes:Number(se.minutes),on:se.on||null,
          backup_id:se.backup_id || crypto.randomUUID(),note:se.note??null,created_at:se.created_at||nowIso()});
        sessionsAdded++;
      }
      await recountHours(pid);
    }

    /* Progress history: like sessions and photos, nothing can reproduce it —
       the current percentage says where a canvas is, never when the work
       happened. Matched on the moment and the two percentages, so restoring the
       same backup twice does not count the same diamonds twice. */
    let progressAdded = 0;
    for (const h of (data.progress || [])) {
      const pid = idMap.get(h.project_id);
      if (!pid || h.from == null || h.to == null) continue;
      const here = await idb.byIndex('progress', 'project_id', pid);
      if (here.some(x => x.at === h.at && x.from === h.from && x.to === h.to)) continue;
      await idb.put('progress', { project_id: pid, on: h.on || null, at: h.at || nowIso(),
                                  from: Number(h.from) || 0, to: Number(h.to) || 0,
                                  drills: Number(h.drills) || 0 });
      progressAdded++;
    }

    // progress photos: the only part of a logbook that cannot be re-downloaded
    let photos = 0, photosFailed = 0;
    const seenPhotos = new Set();
    for (const ph of (await idb.all('photos'))) seenPhotos.add(ph.project_id + '::' + ph.file);
    for (const ph of (data.photos || [])) {
      const pid = idMap.get(ph.project_id);
      if (!pid || !ph.data) { photosFailed++; continue; }
      if (seenPhotos.has(pid + '::' + ph.file)) continue;      // restoring twice is safe
      try {
        if (!await restoreMedia('photos/' + ph.file, ph.data)) { photosFailed++; continue; }
        await idb.put('photos', { project_id: pid, file: ph.file, caption: ph.caption ?? null,
                                  taken_at: ph.taken_at ?? null, created_at: ph.created_at || nowIso() });
        seenPhotos.add(pid + '::' + ph.file);
        photos++;
      } catch { photosFailed++; }
    }

    /* A cover you chose yourself is not in any catalogue: it comes back from
       the backup, under its own name, and the project keeps pointing at it. */
    let ownCovers = 0;
    const ownHere = new Set();
    for (const c of (data.covers || [])) {
      if (!c || !isOwnCover(c.file) || !c.data) continue;
      try {
        if (await restoreMedia('covers/' + c.file, c.data)) { ownHere.add(c.file); ownCovers++; }
      } catch { /* a cover that will not decode is not worth failing a restore for */ }
    }
    if (ownHere.size) {
      for (const row of data.projects) {
        const pid = idMap.get(row.id);
        if (!pid || !ownHere.has(row.cover)) continue;
        const mine = await getProject(pid);
        if (!mine || isOwnCover(mine.cover)) continue;      // a choice made here wins
        mine.cover = row.cover;
        mine.updated_at = nowIso();
        await idb.put('projects', mine);
      }
    }

    /* Settings, the colour lists borrowed from DAC and DAC's own drill list.
       All merged: a colour list already here is kept unless the backup's is newer. */
    if (data.prefs && typeof data.prefs === 'object') {
      const prefs = (await idb.get('meta', 'prefs')) || {};
      if (data.prefs.currency) prefs.currency = String(data.prefs.currency).slice(0, 3).toUpperCase();
      if (Array.isArray(data.prefs.excluded)) prefs.excluded = data.prefs.excluded;
      if (data.prefs.hints && typeof data.prefs.hints === 'object')
        prefs.hints = { ...(prefs.hints || {}), ...data.prefs.hints };
      await idb.put('meta', prefs, 'prefs');
    }
    if (data.drills && typeof data.drills === 'object') {
      const known = (await idb.get('meta', 'drills')) || {};
      let any = false;
      for (const c of Object.values(data.drills)) {
        const clean = cleanColour(c);
        if (clean) { known[clean.code] = clean; any = true; }
      }
      if (any) await idb.put('meta', known, 'drills');
    }
    let legends = 0;
    if (data.legends && typeof data.legends === 'object') {
      const all = (await idb.get('meta', 'legends')) || {};
      for (const [v, got] of Object.entries(data.legends)) {
        const codes = Array.isArray(got && got.codes) ? got.codes.map(cleanColour).filter(Boolean) : null;
        if (!codes || !codes.length) continue;
        if (all[v] && String(all[v].at || '') >= String(got.at || '')) continue;
        all[v] = { codes, at: got.at || nowIso(), shape: got.shape || null,
          ...(got.from === 'page' ? { from: 'page' } : {}),
          ...(Number.isSafeInteger(got.totalDrills) && got.totalDrills >= 0 ? { totalDrills: got.totalDrills } : {}) };
        legends++;
      }
      if (legends) await idb.put('meta', all, 'legends');
    }

    /* Challenges. One already here under the same name is left as it is — a
       restore merges, and the one on this phone may have been edited since.
       Hand-picked kits are named by id, and ids differ between phones, so they
       are carried across through the same map the sessions and photos use. */
    let challengesAdded = 0;
    if (Array.isArray(data.challenges)) {
      const mine = (await idb.get('meta', 'challenges')) || [];
      const have = new Set(mine.map((c) => String(c.name || '').toLowerCase()));
      let nextId = mine.reduce((n, c) => Math.max(n, c.id), 0) + 1;
      for (const raw of data.challenges) {
        const c = normaliseChallenge(raw);
        if (!c.name || have.has(c.name.toLowerCase())) continue;
        have.add(c.name.toLowerCase());
        for (const group of c.groups) for (const condition of group.conds)
          if (condition.f === 'tags') condition.vals = condition.vals.map(v=>tagMap.get(v) || 'removed');
        c.picks = c.picks.map((id) => idMap.get(id)).filter((id) => id != null);
        mine.push({ ...c, id: nextId++, created_at: (raw && raw.created_at) || nowIso() });
        challengesAdded++;
      }
      if (challengesAdded) await idb.put('meta', mine, 'challenges');
    }

    /* Covers are not carried in the backup — they would treble its size — so
       they come from the catalogue, which is why it has to be synced first.
       This is backfillCovers rather than a fetch of its own: restore used to
       pull only the single main image, leaving the carousel listing pictures
       that had never been downloaded. One implementation, one behaviour. */
    let covers = 0, coversMissing = 0;
    try { covers = await backfillCovers(); } catch { /* recoverable: the next sync retries */ }
    for (const [, pid] of idMap) {
      const row = await getProject(pid);
      if (row && !onDisk(row.cover)) coversMissing++;
    }

    return {
      added, updated, fieldsChanged, ambiguous, sessions: sessionsAdded, progress: progressAdded,
      ownCovers, legends, challenges: challengesAdded,
      skipped: data.projects.length - added - updated,
      photos, photosFailed,
      covers, coversMissing,
      catalogueEmpty: (await summary()).total === 0
    };
  }

  /* Everything the summary page shows, for all time or for one year or month.
     Three different questions live here and they key off three different dates,
     which is stated on each tile rather than hidden: what you FINISHED keys off
     date_completed, what you BOUGHT off the order or delivery date, and time
     spent off the dates of the sessions themselves. Mixing them into one number
     would make a tidier page and a dishonest one. */
  if (p === '/summary') {
    const year = q(url, 'year'), month = q(url, 'month');
    const period = !year ? null : (month ? `${year}-${month}` : String(year));
    const inPeriod = (d) => !period || (typeof d === 'string' && d.startsWith(period));

    const rows = await projects();
    // sessions left behind by projects deleted before they were cleaned up
    const live = new Set(rows.map(r => r.id));
    const sessions = (await idb.all('sessions')).filter(x => live.has(x.project_id));
    const history = (await idb.all('progress')).filter(x => live.has(x.project_id));
    const today = nowIso().slice(0, 10);
    const owned = rows.filter(r => r.status !== 'wishlist');
    const acquired = (r) => r.date_ordered || r.date_received || null;

    /* Each record carries its own scope rather than the page carrying one for
       all of them. "The dearest kit I finished" is not a question anybody asks;
       "the dearest kit I own" is. So money and canvas size are about the stash,
       duration and pace are about what you finished, and the few that are worth
       both ways say so in their own name. */
    const finished = rows.filter(r => wasCompleted(r) && inPeriod(r.date_completed));
    const acquiredInPeriod = owned.filter(r => inPeriod(acquired(r)));
    const retained = rows.filter(isOwned);
    const scope = period ? acquiredInPeriod : retained;
    const datedKits = scope.filter(r => acquired(r)).map(r => ({
      id: r.id, title: r.title, shop: r.shop || null, status: r.status,
      date: acquired(r), dateType: r.date_ordered ? 'Ordered' : 'Received'
    }));
    const unfinishedKits = datedKits.filter(r => ['received', 'started', 'onHold'].includes(r.status));
    const rankKits = (direction, list = datedKits) => [...list].sort((a, b) =>
      direction * a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || a.id - b.id
    ).slice(0, 10);

    const mins = sessions.filter(x => inPeriod(x.on))
                         .reduce((n, x) => n + (Number(x.minutes) || 0), 0);
    const dayset = new Set(sessions.filter(x => inPeriod(x.on) && Number(x.minutes) > 0).map(x => x.on));

    /* The longest run of consecutive days with a session in it. */
    const sorted = [...dayset].sort();
    let streak = 0, run = 0, prev = null;
    for (const d of sorted) {
      const gap = prev ? Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(prev + 'T00:00:00Z')) / 86400000) : null;
      run = gap === 1 ? run + 1 : 1;
      if (run > streak) streak = run;
      prev = d;
    }

    const span = (a, b) => {
      if (!a || !b) return null;
      const x = Date.parse(a + 'T00:00:00Z'), y = Date.parse(b + 'T00:00:00Z');
      if (!Number.isFinite(x) || !Number.isFinite(y) || y < x) return null;
      return Math.round((y - x) / 86400000);
    };
    const held = (r) => parseHolds(r).reduce((n, hh) =>
      n + (hh && hh.held ? (span(hh.held, hh.restarted || today) || 0) : 0), 0);

    /* A period has to be applied with the date that belongs to the fact. Time
       put down is measured by when it was put down, and time at the board by
       when you sat at it — neither has anything to do with when the kit was
       bought. Scoping those by the order date is how "longest put down" came to
       name one canvas for 2026 and a different one for all time: the real
       record was on a kit bought the year before. */
    const from = !period ? '0000-01-01' : (period.length === 4 ? `${period}-01-01` : `${period}-01`);
    const to = !period ? '9999-12-31' : (period.length === 4 ? `${period}-12-31`
      : new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0))
          .toISOString().slice(0, 10));
    const overlap = (a, b) => {
      const start = a > from ? a : from, end = b < to ? b : to;
      return end < start ? 0 : (span(start, end) || 0);
    };
    /** Days this project spent put down inside the period. */
    const heldIn = (r) => parseHolds(r).reduce((n, hh) =>
      n + (hh && hh.held ? overlap(hh.held, hh.restarted || today) : 0), 0);

    const sessionsIn = sessions.filter(x => inPeriod(x.on));
    const byProjectIn = new Map();
    for (const x of sessionsIn) {
      const e = byProjectIn.get(x.project_id) || { mins: 0, n: 0, longest: 0 };
      e.mins += Number(x.minutes) || 0; e.n++;
      e.longest = Math.max(e.longest, Number(x.minutes) || 0);
      byProjectIn.set(x.project_id, e);
    }
    const timed = rows.filter(r => byProjectIn.has(r.id));
    const worked = (r) => byProjectIn.get(r.id) || { mins: 0, n: 0, longest: 0 };
    const putDown = rows.filter(r => heldIn(r) > 0);

    const area = (r) => (r.width_in && r.height_in) ? r.width_in * r.height_in : null;
    const one = (list, value, pick) => {
      const cand = list.map(r => ({ r, v: value(r) })).filter(x => x.v != null && Number.isFinite(x.v));
      if (!cand.length) return null;
      const best = cand.reduce((a, b) => pick(a.v, b.v) ? a : b);
      return { id: best.r.id, title: best.r.title, value: best.v, shop: best.r.shop || null,
               width_in: best.r.width_in ?? null, height_in: best.r.height_in ?? null,
               currency: best.r.currency || null };
    };
    const most = (list, f) => one(list, f, (a, b) => a >= b);
    const least = (list, f) => one(list, f, (a, b) => a <= b);

    const takenIncl = (r) => span(r.date_started, r.date_completed);
    const takenExcl = (r) => { const t = takenIncl(r); return t == null ? null : Math.max(0, t - held(r)); };
    const everHeld = putDown.length;
    const byProject = (id) => sessions.filter(x => x.project_id === id);

    // diamonds placed: finished canvases, plus part-done ones when nothing is
    // filtering — partial progress carries no date, so it belongs to no month
    const placedAll = Math.round(owned.filter(r => r.status !== 'abandoned').reduce((n, r) =>
      n + (wasCompleted(r) ? (Number(r.drills) || 0)
                                    : (Number(r.drills) || 0) * (Number(r.progress) || 0) / 100), 0));
    /* Diamonds placed inside a period, from the recorded changes: each one
       carries the percentage before and after and the drill count at the time.
       Only work done since progress history existed can be counted, so the page
       says when the record starts rather than quietly reporting a small number
       as though it were the whole story. */
    const changedIn = history.filter(x => inPeriod(x.on));
    const hasHistoryIn = new Set(changedIn.map(x => x.project_id));
    /* A canvas finished in the period counts in full unless its own progress
       was recorded during it, in which case the record is the better answer and
       counting both would count the same diamonds twice. This is what makes the
       figure right for work done before any history existed. */
    const placedIn = Math.round(
      changedIn.reduce((n, x) => n + (Number(x.drills) || 0) * ((x.to - x.from) / 100), 0)
      + finished.filter(r => !hasHistoryIn.has(r.id))
                .reduce((n, r) => n + (Number(r.drills) || 0), 0));
    const historyFrom = history.length
      ? history.map(x => x.on).sort()[0] : null;
    const placed = period ? placedIn : placedAll;
    // everything still waiting to be placed, which is a fact about the stash as
    // it stands rather than about any month, so it is only ever the whole thing
    const remaining = remainingDrills(rows);
    /* A project with no order or delivery date belongs to no year, so the years
       never add up to All time. That is honest but invisible, and looks like an
       error — the page says how many are unaccounted for. */
    const undated = owned.filter(r => !acquired(r)).length;

    const allDates = [
      ...rows.flatMap(r => [r.date_completed, r.date_started, r.date_destashed, r.date_gifted, acquired(r)]),
      ...sessions.map(x => x.on)
    ].filter(d => typeof d === 'string' && /^\d{4}-\d{2}/.test(d));
    const years = [...new Set(allDates.map(d => d.slice(0, 4)))].sort().reverse();
    // only the months that have something in them — twelve chips where nine are
    // empty is just noise to scroll past
    const months = year
      ? [...new Set(allDates.filter(d => d.startsWith(year + '-')).map(d => d.slice(5, 7)))].sort()
      : [];

    const counted = (list, key) => Object.entries(list.reduce((a, r) => {
      const k = key(r); if (k) a[k] = (a[k] || 0) + 1; return a;
    }, {})).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;

    const bought = acquiredInPeriod;
    const preferred = (await idb.get('meta', 'prefs'))?.currency || 'GBP';
    const spendBy = spending(bought, preferred);
    const mainCurrency = spendBy[0]?.currency || null;
    const inMainCurrency = r => purchaseCurrency(r) === mainCurrency;

    /* The colour lists, laid side by side. A kit counts if it has one; the
       rest are left out rather than counted as having no colours, and the page
       says how many were counted. The drill list fills in a name or a colour a
       kit's own list lacks, as it does everywhere else. */
    const legends = (await idb.get('meta', 'legends')) || {};
    const knownDrills = (await idb.get('meta', 'drills')) || {};
    const coloursOf = async (r) => {
      const v = await variantOf(r);
      const got = v && legends[v];
      if (!got || !Array.isArray(got.codes) || !got.codes.length) return null;
      return { id: r.id, title: r.title, shop: r.shop || null, variant: v,
               colours: got.codes.map((c) => {
                 const k = knownDrills[c.code] || {};
                 return { code: c.code, name: c.name || k.name || null, hex: c.hex || k.hex || null,
                          finish: c.finish || null };
               }) };
    };
    const withColours = async (list) => (await Promise.all(list.map(coloursOf))).filter(Boolean);
    const stashColours = await withColours(scope);
    const colours = colourStats(stashColours);
    if (colours) {
      colours.of = scope.length;
      // the drills in everything you have finished, which is to say placed
      colours.placed = distinctDrills(await withColours(finished));
    }

    /* How long things waited. Delivery is between ordering and arriving, so it
       belongs to the period the kit was bought in; the wait to start belongs
       to the period it was started in, which is when the wait ended. */
    const delivered = bought.filter(r => r.date_ordered && r.date_received);
    const deliveryDays = (r) => span(r.date_ordered, r.date_received);
    const startedIn = owned.filter(r => r.date_received && r.date_started && inPeriod(r.date_started));
    const waitDays = (r) => span(r.date_received, r.date_started);
    /* The kit that has sat unstarted the longest is a fact about the stash as
       it stands today, so it is only ever an all-time record. */
    const unstarted = period ? [] : owned.filter(r => r.status === 'received' && (r.date_received || r.date_ordered));

    /* When you work. Minutes, not sessions, so one long Sunday outweighs two
       ten-minute Tuesdays. A single month has only itself to be busiest of. */
    const perMonth = {}, perWeekday = {};
    for (const x of sessionsIn) {
      const mins = Number(x.minutes) || 0;
      if (!mins || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.on || ''))) continue;
      perMonth[x.on.slice(0, 7)] = (perMonth[x.on.slice(0, 7)] || 0) + mins;
      const wd = new Date(x.on + 'T12:00:00Z').getUTCDay();
      perWeekday[wd] = (perWeekday[wd] || 0) + mins;
    }
    const topOf = (o) => Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;
    const busiest = period && period.length === 7 ? null : topOf(perMonth);
    const weekday = topOf(perWeekday);
    const artistCounts = Object.entries(scope.reduce((a, r) => {
      if (r.artist) a[r.artist] = (a[r.artist] || 0) + 1; return a;
    }, {})).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const shapes = scope.reduce((a, r) => {
      const k = /round/i.test(r.shape || '') ? 'round' : /square/i.test(r.shape || '') ? 'square' : null;
      if (k) a[k] = (a[k] || 0) + 1; return a;
    }, {});

    return {
      period: period || null, years, months, mainCurrency,
      forecast: stashForecast(rows, history),
      newestKits: rankKits(-1),
      oldestUnfinishedKits: rankKits(1, unfinishedKits), newestUnfinishedKits: rankKits(-1, unfinishedKits),
      currencies: spendBy.length,
      totals: {
        done: period ? finished.length : rows.filter(r => wasCompleted(r)).length,
        bought: period ? bought.length : retained.length,
        disposed:owned.length-retained.length,
        sales:sales(rows.filter(r=>inPeriod(r.date_destashed))),
        placed, partial: !period,
        days: dayset.size,
        hours: Math.round(mins / 60 * 10) / 10,
        streak, remaining, undated, historyFrom,
        spendBy,
        sessions: sessions.filter(x => inPeriod(x.on)).length,
        everHeld
      },
      // whether the "not counting time put down" figures can differ at all
      heldAmongFinished: finished.filter(r => held(r) > 0).length,
      records: {
        biggestSize: most(scope, area), smallestSize: least(scope, area),
        mostDiamonds: most(scope, r => Number(r.drills) || null),
        fewestDiamonds: least(scope, r => Number(r.drills) || null),
        // the same four again, about the ones you actually finished
        biggestFinished: most(finished, area), smallestFinished: least(finished, area),
        mostDiamondsFinished: most(finished, r => Number(r.drills) || null),
        fewestDiamondsFinished: least(finished, r => Number(r.drills) || null),
        longestDays: most(finished, takenIncl), shortestDays: least(finished, takenIncl),
        longestDaysNet: most(finished, takenExcl), shortestDaysNet: least(finished, takenExcl),
        mostHours: most(timed, r => worked(r).mins / 60 || null),
        fewestHours: least(timed, r => worked(r).mins / 60 || null),
        // diamonds an hour, over canvases you actually finished and timed
        fastest: most(finished, r => (r.hours > 0 && r.drills) ? Math.round(r.drills / r.hours) : null),
        slowest: least(finished, r => (r.hours > 0 && r.drills) ? Math.round(r.drills / r.hours) : null),
        mostSessions: most(timed, r => worked(r).n || null),
        longestSession: most(timed, r => worked(r).longest || null),
        // Compare prices only within the headline currency for this period.
        dearest: most(bought.filter(inMainCurrency), r => Number(r.price) || null),
        // what a canvas cost per thousand diamonds — the only honest way to
        // compare a small dear kit with a big cheap one
        bestValue: least(bought.filter(inMainCurrency), r => (r.price > 0 && r.drills > 0)
          ? Math.round(r.price / (r.drills / 1000) * 100) / 100 : null),
        longestHeld: most(putDown, r => heldIn(r) || null),
        quickestDelivery: least(delivered, deliveryDays),
        slowestDelivery: most(delivered, deliveryDays),
        quickestStart: least(startedIn, waitDays),
        longestWaitToStart: most(startedIn, waitDays),
        longestUnstarted: most(unstarted, r => span(r.date_received || r.date_ordered, today))
      },
      favourites: {
        artist: counted(scope, r => r.artist),
        shop: counted(scope, r => r.shop),
        artists: artistCounts.slice(0, 3),
        artistCount: artistCounts.length,
        shapes,
        busiestMonth: busiest ? { month: busiest[0], hours: Math.round(busiest[1] / 6) / 10 } : null,
        weekday: weekday ? { day: Number(weekday[0]), hours: Math.round(weekday[1] / 6) / 10 } : null
      },
      colours
    };
  }

  /* Projects added before the app filled in a status's implied dates have no
     order date at all, so they belong to no month and the years never add up.
     Their real order dates are gone; the day each was added to the logbook is
     the closest honest thing left, and it is at least a date you were holding
     the kit in mind. Only ever run deliberately, and only on projects that have
     neither an order nor a delivery date — nothing you typed is touched. */
  if (p === '/projects/backfill-dates' && m === 'POST') {
    const rows = await projects();
    let filled = 0;
    for (const row of rows) {
      if (row.status === 'wishlist') continue;
      if (row.date_ordered || row.date_received) continue;
      const added = String(row.created_at || row.updated_at || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(added)) continue;
      row.date_ordered = added;
      row.updated_at = nowIso();
      await idb.put('projects', row);
      filled++;
    }
    return { filled };
  }

  if (p === '/projects/backfill-dates' && m === 'GET') {
    const rows = await projects();
    return { candidates: rows.filter(r => r.status !== 'wishlist'
      && !r.date_ordered && !r.date_received
      && /^\d{4}-\d{2}-\d{2}$/.test(String(r.created_at || r.updated_at || '').slice(0, 10))).length };
  }

  /* Is this listing already in the logbook? Answered the way the order import
     answers it, so the two agree: the same listing, or failing that the same
     name — a kit typed in by hand has no listing behind it and is still the
     same canvas. A wish list entry counts: that is the row you meant to find. */
  if (p === '/projects/find' && m === 'GET') {
    const shop = q(url, 'shop');
    const handle = q(url, 'handle');
    const title = norm(q(url, 'title') || '');
    const rows = await projects();
    const hit = (handle && rows.find(r => r.dac_handle === handle && (r.shop || 'dac') === (shop || 'dac')))
             || (title && rows.find(r => norm(r.title) === title));
    return hit ? { id: hit.id, title: hit.title, status: hit.status } : { id: null };
  }

  /* Every DAC kit you own, with what it takes to open its product page. A wish
     list kit is not bought, so it is never marked as purchased. A kit the
     catalogue cannot link to a DAC listing is listed as missing instead. */
  /* Drill colours from the kits' own pages: no sign-in, and kits you have
     only wished for count too, since the page does not care who is asking. */
  if (p === '/dac/palettes') {
    const cache = await catalogue();
    const legends = (await idb.get('meta', 'legends')) || {};
    const kits = [], missing = [], seen = new Set();
    for (const r of await projects()) {
      if ((r.shop || 'dac') !== 'dac' || !r.dac_handle) continue;
      const c = cache.rows.find(x => x.shop === 'dac' && x.handle === r.dac_handle);
      if (!c || !c.variant_id) { missing.push(r.title); continue; }
      if (seen.has(c.variant_id)) continue;      // two of a kit share one list
      seen.add(c.variant_id);
      kits.push({ variant: c.variant_id, handle: c.handle, sku: c.sku || null, title: r.title,
                  have: (legends[c.variant_id] || {}).from === 'page' });
    }
    const want = kits.filter(k => !k.have);
    const live = [...jobs.values()].find(j => j.kind === 'palettes' && j.state === 'running');
    if (m === 'GET') return { total: kits.length, have: kits.length - want.length,
                              candidates: want.length, missing: missing.length,
                              running: live ? live.id : null };
    if (m !== 'POST') throw Object.assign(new Error('Not found'), { status: 404 });
    if (live) return { job: live.id };
    /* Explicit refresh includes saved lists even when other kits still have
       none published. Otherwise fill missing lists first, as before. */
    const rows = q(url, 'all') === '1' ? kits : want.length ? want : kits;
    const job = newJob('palettes-' + Date.now());
    job.kind = 'palettes';
    job.total = rows.length;
    (async () => {
      try {
        job.result = await fetchPalettes(rows, (n, title) => { job.done = n; job.message = title || ''; });
        job.state = 'done';
      } catch (e) { job.error = e.message; job.state = 'error'; }
    })();
    return { job: job.id };
  }

  if (p === '/dac/kits' && m === 'GET') {
    const cache = await catalogue();
    const kits = [], missing = [], seen = new Set();
    for (const r of await projects()) {
      if ((r.shop || 'dac') !== 'dac' || !r.dac_handle) continue;
      if (!DAC_STATUS[r.status]) continue;
      const c = cache.rows.find(x => x.shop === 'dac' && x.handle === r.dac_handle);
      if (!c || !c.variant_id || !c.sku) { missing.push(r.title); continue; }
      if (seen.has(c.variant_id)) continue;      // two of a kit share one legend
      seen.add(c.variant_id);
      kits.push({ variant: c.variant_id, handle: c.handle, sku: c.sku, name: r.title });
    }
    /* The first run marks only a few, so you can check them on DAC before the
       rest are touched: "Already purchased" is a toggle. */
    /* Kept under its own key: an earlier version counted "already ticked" as a
       successful trial, and a bug made every kit look already ticked. */
    const trial = (await idb.get('meta', 'dacTrial')) || {};
    const piloted = !!trial.done && trial.v === DAC_TRIAL;
    return { kits, missing, piloted };
  }

  /* What a run brought back. Only legends are kept: nothing on a project
     changes, whatever the result says. */
  if (p === '/dac/legends' && m === 'POST') {
    const r = readSyncResult(json());
    const all = (await idb.get('meta', 'legends')) || {};
    const at = nowIso();
    for (const [v, codes] of Object.entries(r.legends)) all[v] = { codes, at, shape: r.shapes[v] || null };
    await idb.put('meta', all, 'legends');
    /* DAC's own drill list: what a bare code looks like. Merged rather than
       replaced, so a shape missing from one sync keeps what an earlier one knew. */
    let drills = 0;
    if (Object.keys(r.drills).length) {
      const known = (await idb.get('meta', 'drills')) || {};
      for (const [code, c] of Object.entries(r.drills)) { known[code] = c; drills++; }
      await idb.put('meta', known, 'drills');
    }
    // a trial counts only once a press has been seen to work
    if (r.marked) await idb.put('meta', { done: true, at, v: DAC_TRIAL }, 'dacTrial');
    return { legends: Object.keys(r.legends).length, drills, marked: r.marked, already: r.already, deferred: r.deferred,
             pending: r.pending, missing: r.missing.slice(0, 20), error: r.error,
             total: Object.keys(all).length };
  }

  /* The drills in your kits, for the logbook's "has drill" filter to offer:
     the ones that answer what has been typed, or with nothing typed, the ones
     in most of your kits. A drill is its code here, whatever its finish,
     because that is how the filter matches — the same as the finder. */
  if (p === '/colours/drills' && m === 'GET') {
    const legends = (await idb.get('meta', 'legends')) || {};
    const known = (await idb.get('meta', 'drills')) || {};
    const query = drillQuery(q(url, 'q'));
    const seen = new Map();
    const kits = await projects();
    const facts = await colourFacts(kits);
    const byCode = new Map();
    for (const v of [...Object.values(legends),...kits.map(r=>r.local_legend).filter(Boolean)])
      for (const c of v.codes || []) {
        const code = String(c.code).toUpperCase();
        const d = byCode.get(code) || { code: c.code, name: null, hex: null };
        d.name = d.name || c.name || (known[c.code] || {}).name || null;
        d.hex = d.hex || c.hex || (known[c.code] || {}).hex || null;
        byCode.set(code, d);
      }
    for (const f of facts.values())
      for (const code of f.codes) seen.set(code, (seen.get(code) || 0) + 1);
    const list = [...byCode.entries()]
      .filter(([code]) => seen.has(code))
      .filter(([code, d]) => !query.code || drillMatches(query, code, d.name))
      .map(([code, d]) => ({ ...d, kits: seen.get(code) }))
      .sort((a, b) => b.kits - a.kits || String(a.code).localeCompare(String(b.code), 'en', { numeric: true }));
    return { drills: list.slice(0, query.code ? 12 : 8) };
  }

  /* Which of your kits holds this drill? By code exactly, or by colour name. */
  if (p === '/colours' && m === 'GET') {
    const want = String(q(url, 'q') || '').trim();
    const all = (await idb.get('meta', 'legends')) || {};
    const kits = (await projects()).filter(r=>hasKit(r) || q(url,'history')==='1');
    let legends=0;
    if (!want) {
      /* Nothing typed yet: the drills most of your kits share, to tap. Counted
         over your kits, not the colour lists, so a kit bought twice counts twice. */
      const count = new Map();
      for (const r of kits) {
        const v = await variantOf(r);
        const codes=r.local_legend?.codes || (v && all[v]?.codes);
        if (!codes) continue;
        legends++;
        for (const code of new Set(codes.map(c=>c.code))) count.set(code,(count.get(code)||0)+1);
      }
      const known = (await idb.get('meta', 'drills')) || {};
      const top = [...count].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'en', { numeric: true }))
        .slice(0, 18).map(([code, kits]) => ({ code, kits, hex: (known[code] || {}).hex || null }));
      return { legends, results: [], top };
    }
    // a code is matched as a code, a word against names: see drillQuery
    const query = drillQuery(want);
    const drills = (await idb.get('meta', 'drills')) || {};      // DAC's own drill list, once
    const results = [];
    let searched = 0;
    for (const r of kits) {
      const v = await variantOf(r);
      const codes = r.local_legend?.codes || (v && all[v] ? all[v].codes : null);
      if (!codes) continue;
      searched++;
      /* A name search looks in DAC's drill list as well as the legend, because
         a legend is bare codes: "black" only finds 310 once that list is here. */
      const named = (c) => c.name || (!r.local_legend && drills[c.code]?.name) || '';
      const hit = codes.find(c => c.code.toUpperCase() === query.code)
               || (query.byName && codes.find(c => drillMatches(query, null, named(c))));
      if (hit) {
        const k = r.local_legend ? {} : drills[hit.code] || {};
        results.push({ id: r.id, title: r.title, status: r.status, cover: r.cover || null,
                       colour: { ...hit, name: hit.name || k.name || null, hex: hit.hex || k.hex || null } });
      }
    }
    return { legends:searched, searched, results };
  }

  /* Pictures fetched before covers went full width. Offered as a count first so
     Settings can stay quiet when there is nothing to catch up on. */
  /* Worked out from the projects themselves rather than from a box on one
     screen, so it is the same answer on any screen and after any reload — and
     it can say which kits are still waiting, not just how many. */
  if (p === '/projects/upgrade-covers' && m === 'GET') {
    const rows = (await projects()).filter(r => !!r.dac_handle);
    const pending = rows.filter(needsHifi);
    return {
      total: rows.length,
      done: rows.length - pending.length,
      candidates: pending.length,
      pending: pending.map(r => ({ id: r.id, title: r.title })),
      running: [...jobs.values()].find(j => j.kind === 'covers' && j.state === 'running')?.id || null
    };
  }

  if (p === '/projects/upgrade-covers' && m === 'POST') {
    /* Two runs at once would fetch everything twice, so a second ask joins the
       one already going rather than starting another. */
    const live = [...jobs.values()].find(j => j.kind === 'covers' && j.state === 'running');
    if (live) return { job: live.id };
    if (!q(url, 'job')) return { upgraded: await upgradeCovers() };

    const job = newJob('covers-' + Date.now());
    job.kind = 'covers';
    const rows = (await projects()).filter(needsHifi);
    job.total = rows.length;
    (async () => {
      try {
        await upgradeCovers((n, title) => { job.done = n; job.message = title || ''; });
        job.result = { upgraded: job.done };
        job.state = 'done';
      } catch (e) { job.error = e.message; job.state = 'error'; }
    })();
    return { job: job.id };
  }

  if (p === '/stats') {
    const rows = await projects();
    const preferred = (await idb.get('meta', 'prefs'))?.currency || 'GBP';
    const byArtist = {};
    /* A wish list kit has not been bought, so nothing about it is a fact yet:
       not its price, not its diamonds, not the shop you would have bought it
       from. It stays out of every total. An abandoned one is different — you
       did pay for it, and you did own those diamonds — so it counts towards
       what you have spent, and only out of what is left to place. */
    const bought = rows.filter(r => r.status !== 'wishlist');
    const owned = bought.filter(r => r.status !== 'abandoned');
    // Match the logbook's artist filter: casing and outer whitespace do not
    // make a second artist. Keep the whole checklist, not just the top eight.
    const current = owned.filter(isOwned);
    const finishedArtists = new Set(rows.filter(wasCompleted).map(r=>(r.artist||'').trim().toLowerCase()));
    const artistProgress = new Map();
    for (const r of current) {
      const artist = (r.artist || '').trim(), key = artist.toLowerCase();
      if (!key) continue;
      if (!artistProgress.has(key)) artistProgress.set(key, { artist, n: 0, completed: false });
      const a = artistProgress.get(key);
      a.n++;
      a.completed = finishedArtists.has(key);
    }
    const artistsToTry = [...artistProgress.values()].filter(a => !a.completed)
      .sort((a, b) => b.n - a.n || a.artist.localeCompare(b.artist))
      .map(({ artist, n }) => ({ artist, n }));
    const placedOn = list => Math.round(list.reduce((n, r) => n + (wasCompleted(r)
      ? (Number(r.drills) || 0)
      : (Number(r.drills) || 0) * (Number(r.progress) || 0) / 100), 0));
    const sum = (f, list = bought) => list.reduce((n, r) => n + (Number(r[f]) || 0), 0);
    bought.forEach(r => { if (r.artist) byArtist[r.artist] = (byArtist[r.artist] || 0) + 1; });
    return {
      projects: rows.length, wishlist: rows.length - bought.length,
      drills: sum('drills'), hours: sum('hours'),
      completed: rows.filter(r => wasCompleted(r)).length,
      artistsToTry,
      artistsOwned: artistProgress.size,
      placed: placedOn(owned),
      currentDrills: sum('drills',current), currentPlaced: placedOn(current),
      currentEstimates: current.filter(r=>r.drills_estimated).length,
      remaining: remainingDrills(rows),
      estimatedCounts: rows.filter(r => r.drills_estimated).length,
      byStatus: Object.entries(rows.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {}))
                      .map(([status, n]) => ({ status, n })),
      topArtists: Object.entries(byArtist).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                        .slice(0, 8).map(([artist, n]) => ({ artist, n })),
      topShops: shopSpending(bought, preferred),
      spendBy: spending(bought, preferred)
    };
  }

  if (p === '/export') {
    const rows = (await projects()).map(r=>({...r}));
    const tags = await getTags();
    for (const r of rows) {
      r.tags = assigned(r,tags).map(t=>t.name).join(' | ');
      delete r.disposition;
      delete r.disposition_on;
    }
    const cols = ['id',...PROJECT_FIELDS.filter(k=>k!=='grid'),'created_at','updated_at'];
    const esc = (v) => v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    return { __csv: [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n') };
  }

  throw Object.assign(new Error('Unknown endpoint ' + p), { status: 404 });
}


