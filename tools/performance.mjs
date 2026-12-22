// Optional local Chromium benchmark. An isolated context and intercepted
// requests keep the fixture separate from any installed logbook or network.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const origin = 'http://localhost';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/seed') return route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' });
    if (!/^\/(?:[\w-]+\/)*[\w-]+\.[\w]+$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: new URL('../app' + url.pathname, import.meta.url).pathname });
  });
  await page.addInitScript(() => {
    window.reads = {};
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      reads[this.name] = (reads[this.name] || 0) + 1;
      return getAll.apply(this, args);
    };
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.card')) return;
      window.readyTime = performance.now();
      observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto(origin + '/seed');
  await page.evaluate(async () => {
    const { open } = await import('/local/idb.js');
    const db = await open();
    const tx = db.transaction(['projects','catalogue','meta','sessions','progress'], 'readwrite');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    const meta = tx.objectStore('meta');
    const legends = {};
    for (let i = 1; i <= 7700; i++) {
      const common = { title: 'Lake painting ' + i, artist: 'Artist ' + i%18, shop: 'dac',
        drills: 74500, colors: 55, width_in: 24, height_in: 29, shape: 'Square' };
      tx.objectStore('catalogue').put({ ...common, handle: 'lake-' + i, variant_id: i,
        title_norm: common.title.toLowerCase(), kind: 'kit', price: 45,
        images: Array.from({ length: 4 }, (_, n) => 'https://example.test/covers/lake-' + i + '-' + n + '.jpg') });
      if (i <= 200) {
        tx.objectStore('projects').put({ ...common, id: i, status: i <= 160 ? 'received' : 'completed',
          dac_handle: 'lake-' + i, cover_hifi: 3 });
        legends[i] = { codes: Array.from({ length: 55 }, (_, k) => ({ code: String(300+k), hex: '#54836e' })) };
      }
      if (i <= 600) for (const name of ['sessions','progress']) {
        tx.objectStore(name).put({ id: i, project_id: 161+i%40, on: '2025-04-01', minutes: 30, progress: 70 });
      }
    }
    meta.put(legends, 'legends');
    meta.put(Array.from({ length: 5 }, (_, i) => ({ id: i+1, name: 'Challenge ' + i, picks: [], req: 'finish',
      groups: [{ mode: 'all', conds: [{ f: 'artist', vals: ['Artist ' + i] }] }] })), 'challenges');
    meta.put(true, 'sessionsMigrated');
    meta.put(Array.from({ length: 40 }, (_, i) => ({ id: i+1, earliest: '', deadline: '' })), 'queue');
    await done;
  });

  for (const width of [390, 1028]) {
    await page.setViewportSize({ width, height: 850 });
    for (let i = 0; i < 2; i++) {
      await page.goto(origin + '/index.html?run=' + width + '-' + i + '#/');
      await page.waitForSelector('.card');
      console.log(width, 'startup', await page.evaluate(() => ({ ms: Math.round(readyTime), reads })));
    }
    await page.evaluate(() => { location.hash = '#/queue'; });
    await page.waitForSelector('.queue-row');
    const data = await page.evaluate(async () => {
      const moves = [];
      window.reads = {};
      for (let i = 0; i < 11; i++) {
        const first = document.querySelector('.queue-open').dataset.go;
        const start = performance.now();
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Queue did not move')), 10000);
          const observer = new MutationObserver(() => {
            if (document.querySelector('.queue-open')?.dataset.go === first) return;
            observer.disconnect();
            clearTimeout(timer);
            resolve();
          });
          observer.observe(document.getElementById('app'), { childList: true, subtree: true });
          document.querySelector('[data-place="1"] [data-step="-1"]').click();
        });
        document.querySelector('.queue-row').getBoundingClientRect();
        moves.push(performance.now() - start);
        await new Promise(requestAnimationFrame);
      }
      return { medianMs: Math.round(moves.sort((a,b) => a-b)[5]), reads };
    });
    console.log(width, 'queue', data);
  }
} finally {
  await browser.close();
}
