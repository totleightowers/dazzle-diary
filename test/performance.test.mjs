import test from 'node:test';
import assert from 'node:assert/strict';
import { theDb } from './idbshim.mjs';
import * as db from '../app/local/idb.js';
import { mount } from './mount.mjs';

// Count actual full-store reads. Wall-clock cutoffs depend on the machine
// running CI and can hide regressions when the fixture is small.
function fullReads(t) {
  const reads = [];
  const transaction = theDb.transaction.bind(theDb);
  t.mock.method(theDb, 'transaction', (...args) => {
    const tx = transaction(...args);
    const objectStore = tx.objectStore.bind(tx);
    tx.objectStore = name => {
      const store = objectStore(name);
      const all = store.getAll.bind(store);
      store.getAll = () => { reads.push(name); return all(); };
      return store;
    };
    return tx;
  });
  return reads;
}

test('startup shares a catalogue index that survives restart and expires with the shop', async t => {
  await db.put('meta', true, 'sessionsMigrated');
  const item = { shop: 'dac', handle: 'lake', kind: 'kit', variant_id: 20, title: 'Lake', title_norm: 'lake' };
  await db.replaceShop('dac', [item]);
  await db.put('projects', { id: 1, title: 'Lake', status: 'received', shop: 'dac',
    dac_handle: 'lake', cover_hifi: 3, cover: 'lake.jpg' });
  await db.put('meta', { 20: { codes: [{ code: '310' }] } }, 'legends');
  const reads = fullReads(t);
  const m = await mount();
  assert.ok(await m.until(() => m.find('.card')));
  assert.equal(m.find('.card img').getAttribute('src'), '/covers/lake.jpg?thumb=1');
  assert.deepEqual(reads.sort(), ['catalogue', 'projects']);
  assert.deepEqual((await m.api('/projects'))[0].colour.codes, ['310']);

  const { localApi } = await import('../app/local/store.js?restart');
  reads.length = 0;
  const [shops, projects] = await Promise.all([localApi('/shops'), localApi('/projects')]);
  assert.equal(shops.find(s => s.id === 'dac').kits, 1);
  assert.deepEqual(projects[0].colour.codes, ['310']);
  assert.deepEqual(reads, ['projects']);
  await Promise.all([localApi('/catalogue/facets'), localApi('/catalogue/browse')]);
  assert.deepEqual(reads, ['projects', 'catalogue']);

  assert.equal((await m.sync()).state, 'done');
  assert.equal((await m.api('/projects'))[0].colour, null);
  assert.equal((await m.api('/catalogue/browse'))[0].title, 'Moon Eater');
  const restarted = (await import('../app/local/store.js?afterSync')).localApi;
  assert.equal((await restarted('/projects'))[0].colour, null);
});

for (const width of [390, 1028]) {
  test('queue steps and drops preserve rows and avoid list reads at ' + width + 'px', async t => {
    const m = await mount({ width });
    const items = [];
    for (let n = 0; n < 4; n++) {
      const p = await m.seed({ title: 'Plan ' + n, status: 'received', cover: n + '.jpg' });
      items.push({ id: p.id, earliest: '', deadline: '2027-01-01' });
    }
    await m.api('/queue', { method: 'PUT', body: { items } });
    await m.go('#/queue');
    const container = m.find('#queue-rows');
    const scroll = container.parentElement;
    scroll.scrollTop = 130;
    const neighbour = m.find('#side .card');
    const initial = m.all('.queue-row');
    const reads = fullReads(t);
    const check = order => {
      assert.equal(m.find('#queue-rows'), container);
      assert.equal(m.find('#side .card'), neighbour);
      assert.equal(scroll.scrollTop, 130);
      const rows = m.all('.queue-row');
      for (const [i, n] of order.entries()) {
        const el = rows[i];
        assert.equal(el, initial[n]);
        assert.equal(+el.dataset.place, i);
        assert.equal(el.querySelector('.tnum').textContent, String(i + 1));
        assert.equal(el.querySelector('[data-step="-1"]').disabled, i === 0);
        assert.equal(el.querySelector('[data-step="1"]').disabled, i === 3);
      }
    };
    const up = initial[2].querySelector('[data-step="-1"]');
    theDb.transaction.mock.mockImplementationOnce(() => { throw new Error('Save failed'); });
    await up.onclick();
    assert.equal(m.find('.toast').textContent, 'Save failed');
    check([0, 1, 2, 3]);
    await up.onclick();
    check([0, 2, 1, 3]);
    await up.onclick();
    check([2, 0, 1, 3]);
    const drag = async (row, target) => {
      row.ondragstart({ dataTransfer: { setData() {} } });
      await target.ondrop({ preventDefault() {} });
      row.ondragend();
    };
    await drag(initial[2], initial[3]);
    check([0, 1, 3, 2]);
    await drag(initial[2], initial[0]);
    check([2, 0, 1, 3]);
    assert.deepEqual(reads, []);
    assert.deepEqual(await m.api('/queue'), [items[2], items[0], items[1], items[3]]);

    // A status change during this view means the saved queue is shorter.
    await m.api('/projects/' + items[0].id, { method: 'PATCH', body: { status: 'started' } });
    await initial[2].querySelector('[data-step="1"]').onclick();
    assert.equal(m.all('.queue-row').length, 3);
    assert.equal(m.find('.queue-open').dataset.go, '#/p/' + items[2].id);
  });
}
