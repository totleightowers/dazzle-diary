/**
 * Walk the whole app the way a finger would, and check nothing falls over.
 *
 * Most of the bugs that reached the phone were not subtle: a route threw and
 * showed "Something went wrong", a form came back blank, a status that was not
 * one of the seven took the page down. None of them needed a clever test —
 * they needed *any* test that actually rendered the screen and looked at it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync as readdirSyncFs } from 'node:fs';
import { mount } from './mount.mjs';
import { dacExport } from './xlsxfixture.mjs';
import { decodeHtml } from '../app/core/text.js';
import * as idbDirect from '../app/local/idb.js';

/* The IndexedDB shim outlives a single mount, so a test that means "I do not
   own this yet" has to say so — picking a kit you already have now opens it
   instead of adding a second copy. */
const emptyLogbook = async (m) => {
  for (const r of await m.api('/projects')) await m.api('/projects/' + r.id, { method: 'DELETE' });
};

const broke = (m) => /Something went wrong/.test(m.text());

async function app(width = 390) {
  const m = await mount({ width });
  await m.sync();
  const p = await m.seed({
    title: 'Moon Eater', artist: 'Yuumei Art', status: 'started',
    date_ordered: '2026-07-01', date_received: '2026-07-08', date_started: '2026-08-01',
    shop: 'dac', dac_handle: 'moon-eater', drills: 75433, colors: 42,
    price: 169, currency: 'USD', progress: 40, rating: 4
  });
  await m.seed({ title: 'Wanted one', status: 'wishlist', shop: 'dac' });
  await m.seed({ title: 'Given up', status: 'abandoned', shop: 'dac' });
  return { m, p };
}

for (const width of [390, 1028]) {
  const shape = width === 390 ? 'phone' : 'unfolded';

  test(`every screen renders on a ${shape}`, async () => {
    const { m, p } = await app(width);
    for (const hash of ['#/', `#/p/${p.id}`, `#/p/${p.id}/edit`, '#/new',
                        '#/browse', '#/import', '#/settings', '#/licences']) {
      await m.go(hash);
      assert.ok(!broke(m), `${hash} showed the error page on a ${shape}`);
      assert.ok(m.text().trim().length > 40, `${hash} rendered almost nothing`);
    }
  });

  test(`every control on every screen can be tapped on a ${shape}`, async () => {
    const { m, p } = await app(width);
    for (const hash of ['#/', `#/p/${p.id}`, '#/settings', '#/browse']) {
      await m.go(hash);
      const acts = [...new Set(m.all('[data-act]').map(el => el.getAttribute('data-act')))]
        // these leave the screen, delete something, or start a long job
        .filter(a => !['delete', 'delhold', 'delsession', 'delphoto', 'sync', 'syncone',
                       'export', 'backup', 'resetcover', 'commit'].includes(a));
      for (const act of acts) {
        await m.go(hash);
        const el = m.find(`[data-act="${act}"]`);
        if (!el) continue;
        el.dispatchEvent({ type: 'click' });
        await m.settle();
        assert.ok(!broke(m), `tapping ${act} on ${hash} broke the app (${shape})`);
      }
    }
    /* Tapping everything includes the shop switches in Settings, and a shop
       switched off is skipped by a catalogue sync. That preference outlives
       this test in the one database the file shares, so later tests found
       shops that would not sync and catalogues that came back empty — twice.
       Whatever this test turns off, it turns back on. */
    await m.api('/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ excluded: [] }) });
  });
}

test('a project picked from the catalogue arrives with its picture', async () => {
  const m = await mount({ width: 1028 });
  await m.sync();
  await emptyLogbook(m);            // this is the ADD path: nothing here yet
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');
  assert.equal(globalThis.location.hash, '#/new');

  const box = m.find('#formshot');
  assert.ok(box, 'the form has no picture area at all');
  assert.ok(!box.hasAttribute('hidden'), 'the picture area is hidden');
  assert.match(m.find('#formshotimg').getAttribute('src'), /^https?:\/\//,
               'the picture area has no image in it');

  // and it survives the form being rendered again, which a fold does
  await m.go('#/new');
  assert.ok(!m.find('#formshot').hasAttribute('hidden'),
            'the picture went away when the form re-rendered');
  assert.match(m.find('input#title').getAttribute('value'), /Moon Eater/,
               'the details went away when the form re-rendered');
});

test('a status that is not one of the seven does not take the page down', async () => {
  const m = await mount();
  const p = await m.seed({ title: 'From a bad import', status: 'nonsense' });
  await m.go('#/p/' + p.id);
  assert.ok(!broke(m), 'an unknown status broke the project page');
  assert.match(m.text(), /From a bad import/);
});

test('the gallery opens from a cover and holds the photos too', async () => {
  const m = await mount();
  await m.sync();
  const p = await m.seed({ title: 'Moon Eater', status: 'started', shop: 'dac',
                           dac_handle: 'moon-eater' });
  await m.api(`/projects/${p.id}/photos`, { method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array([7]).buffer });
  await m.go('#/p/' + p.id);

  const covers = m.all('.shots img').length;
  assert.ok(covers >= 1, 'the project page shows no cover');
  await m.tap('.shots img');
  assert.ok(m.find('.lb-strip'), 'tapping a cover opened no viewer');
  assert.equal(m.all('.lb-slide').length, covers + 1,
               'the viewer does not hold the covers and the photo');
});

test('removing a photo can be undone, and asks nothing first', async () => {
  const m = await mount();
  const p = await m.seed({ title: 'Moon Eater', status: 'started' });
  for (const n of [1, 2]) await m.api(`/projects/${p.id}/photos`, {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array([n]).buffer });
  await m.go('#/p/' + p.id);
  assert.equal(m.all('.shot').length, 2);

  m.answerConfirms(false);                  // nothing should be asking
  await m.tap('[data-act="delphoto"]');
  assert.equal(m.confirms.length, 0, 'it asked before removing');
  assert.equal(m.all('.shot').length, 1, 'the photo is still on the page');
  assert.equal((await m.api('/projects/' + p.id)).photos.length, 2,
               'it deleted the photo before the offer to undo expired');

  await m.tap('.toast-action');
  assert.equal(m.all('.shot').length, 2, 'undo did not bring it back');
  assert.equal((await m.api('/projects/' + p.id)).photos.length, 2);
});

test('a double tap zooms the viewer and a second one restores it', async () => {
  const m = await mount();
  await m.sync();
  const p = await m.seed({ title: 'Moon Eater', status: 'started', shop: 'dac', dac_handle: 'moon-eater' });
  await m.go('#/p/' + p.id);
  await m.tap('.shots img');
  const slide = m.find('.lb-slide');
  const double = () => { slide.dispatchEvent({ type: 'click' }); slide.dispatchEvent({ type: 'click' }); };

  double();
  assert.ok(slide.classList.contains('zoomed'), 'a double tap did not zoom');
  assert.ok(m.find('.lightbox').classList.contains('has-zoom'), 'the strip still slides while zoomed');
  double();
  assert.ok(!slide.classList.contains('zoomed'), 'a second double tap did not restore it');
  assert.ok(m.find('.lb-strip'), 'zooming closed the viewer');
});

test('pulling the catalogue down updates it', async () => {
  const m = await mount();
  await m.seed({ title: 'Moon Eater', status: 'started' });
  await m.go('#/browse');
  await m.settle();
  const scroll = m.find('#browsebody');
  const text = () => m.find('#pulltext')?.textContent || '';
  const touch = (type, y) => scroll.dispatchEvent({ type, touches: y == null ? [] : [{ clientY: y }] });

  assert.ok(m.find('#pull'), 'there is nowhere for the pull to show');
  // and it is not on the logbook, where refreshing a catalogue means nothing
  await m.go('#/');
  assert.equal(m.find('#pull'), null, 'the logbook still offers to refresh catalogues');
  await m.go('#/browse');
  await m.settle();
  scroll.scrollTop = 0;
  touch('touchstart', 100);
  touch('touchmove', 160);
  assert.match(text(), /Pull to update/, 'a short pull says nothing');
  touch('touchmove', 260);
  assert.match(text(), /Release/, 'a long pull does not offer to update');
  touch('touchend');
  await m.settle();
  assert.notEqual(text(), '', 'releasing did not start an update');

  for (let i = 0; i < 40 && /…/.test(text()); i++) await m.settle();
  assert.equal(text(), '', 'the indicator never went away');

  // part way down the list, a downward drag is scrolling and nothing else
  scroll.scrollTop = 400;
  touch('touchstart', 100);
  touch('touchmove', 300);
  assert.equal(text(), '', 'it tried to refresh while the list was scrolled');
});

test('a progress photo can be shared, when the phone can share', async () => {
  const m = await mount();
  const shared = [];
  m.window.LogbookNative.sharePhoto = (path, title) => { shared.push({ path, title }); return true; };
  const p = await m.seed({ title: 'Moon Eater', status: 'started' });
  await m.api(`/projects/${p.id}/photos`, { method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array([7]).buffer });

  await m.go('#/p/' + p.id);
  await m.tap('.shot .open');
  await m.tap('[data-act="sharephoto"]');
  assert.equal(shared.length, 1, 'nothing was handed to the phone to share');
  assert.match(shared[0].path, /^photos\//, 'it shared the wrong path');
  assert.equal(shared[0].title, 'Moon Eater', 'the photo went out unnamed');
});

test('no share button on a phone that cannot share', async () => {
  const m = await mount();
  delete m.window.LogbookNative.sharePhoto;
  const p = await m.seed({ title: 'Moon Eater', status: 'started' });
  await m.api(`/projects/${p.id}/photos`, { method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array([7]).buffer });
  await m.go('#/p/' + p.id);
  await m.tap('.shot .open');
  assert.ok(m.find('.lb-strip'), 'the viewer did not open');
  assert.equal(m.find('[data-act="sharephoto"]'), null,
               'it offered to share on a build with no way to do it');
});

test('cost and dates are corrected where they are read', async () => {
  const m = await mount();
  const p = await m.seed({ title: 'Moon Eater', status: 'received',
                           date_ordered: '2026-07-01', date_received: '2026-07-08',
                           price: 169, currency: 'USD' });
  await m.go('#/p/' + p.id);

  m.find('#cost_price').value = '54.99';
  m.find('#cost_shipping').value = '4.50';
  m.find('#cost_currency .opt[data-k="GBP"]').dispatchEvent({ type: 'click' });
  await m.tap('[data-act="savecost"]');
  let row = await m.api('/projects/' + p.id);
  assert.equal(row.price, 54.99);
  assert.equal(row.shipping, 4.5);
  assert.equal(row.currency, 'GBP', 'the currency chips did nothing');
  assert.equal(row.price_source, 'you', 'a price typed by hand is still credited to the catalogue');

  /* The timeline row is the control now: tap the date, pick one, done. No
     disclosure to open and no Save to find. */
  await m.go('#/p/' + p.id);
  const started = m.find('[data-act="setdate"][data-k="date_started"]');
  assert.ok(started, 'the timeline has no way to set a date');
  started.value = '2026-08-20';
  started.dispatchEvent({ type: 'change', target: started });
  await m.settle();
  row = await m.api('/projects/' + p.id);
  assert.equal(row.date_started, '2026-08-20');
  assert.equal(row.status, 'started', 'the status did not follow the dates');

  // an empty one invites a tap rather than showing nothing
  await m.go('#/p/' + p.id);
  const empty = m.find('[data-act="setdate"][data-k="date_completed"]');
  assert.equal(empty.getAttribute('value'), '');
  assert.match(empty.parentElement.textContent, /Tap to set/);
});

test('the project leads with managing it, not with editing the record', async () => {
  const m = await mount();
  const p = await m.seed({ title: 'Moon Eater', status: 'started', date_started: '2026-08-01' });
  await m.go('#/p/' + p.id);
  const edit = m.find('[data-go$="/edit"]');
  assert.ok(edit, 'there is no way to the record at all');
  assert.ok(!edit.classList.contains('primary'), 'the record editor is still the loudest thing on the page');
  assert.match(edit.textContent, /Details/);
  await m.go(`#/p/${p.id}/edit`);
  assert.match(m.text(), /Project details/, 'the form still calls itself Edit project');
});

test('a kit not in hand is not offered a session', async () => {
  const m = await mount();
  for (const [status, expected] of [['wishlist', false], ['notReceived', false],
                                    ['received', true], ['started', true]]) {
    const p = await m.seed({ title: status, status,
                             date_received: status === 'received' ? '2026-08-01' : null,
                             date_started: status === 'started' ? '2026-08-01' : null });
    await m.go('#/p/' + p.id);
    assert.equal(!!m.find('[data-act="starttimer"]'), expected,
                 `${status} ${expected ? 'should' : 'should not'} offer to time a session`);
  }
});

test('logging time starts a project that had not been started', async () => {
  const m = await mount();
  const p = await m.seed({ title: 'Waiting', status: 'received', date_received: '2026-08-01' });
  await m.api(`/projects/${p.id}/sessions`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ minutes: 45, on: '2026-08-20' }) });
  const after = await m.api('/projects/' + p.id);
  assert.equal(after.status, 'started');
  assert.ok(after.date_started, 'it was started without a date');

  // but a finished or held project keeps what you said about it
  for (const status of ['completed', 'abandoned', 'onHold']) {
    const q = await m.seed({ title: status, status, date_started: '2026-07-01' });
    await m.api(`/projects/${q.id}/sessions`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minutes: 10, on: '2026-08-20' }) });
    assert.equal((await m.api('/projects/' + q.id)).status, status,
                 `logging time changed a ${status} project`);
  }
});

test('a kit picked from the catalogue shows its pictures and a way to the shop', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');

  assert.ok(m.all('#formshots img').length > 1, 'the form shows only one of the shop pictures');
  assert.equal(m.find('#formshots img').getAttribute('data-act'), 'opengallery',
               'the pictures on the form do not open');
  const link = m.find('.shoplink');
  assert.ok(link, 'no way to see the kit at the shop before adding it');
  assert.match(link.getAttribute('href'), /diamondartclub\.com\/products\//);

  await m.tap('#formshots img');
  assert.ok(m.find('.lb-strip'), 'tapping a picture on the form opened nothing');
  assert.equal(m.all('.lb-slide').length, m.all('#formshots img').length || 1);
});

test('a picture can be pinched, panned and pinched back', async () => {
  const m = await mount();
  await m.sync();
  const p = await m.seed({ title: 'Moon Eater', status: 'started', shop: 'dac', dac_handle: 'moon-eater' });
  await m.go('#/p/' + p.id);
  await m.tap('.shots img');
  const box = m.find('.lightbox'), slide = m.find('.lb-slide');
  const fullImage = slide.querySelector('img');
  fullImage.naturalWidth = 3000; fullImage.naturalHeight = 3000;
  const two = (d) => [{ clientX: 200 - d / 2, clientY: 400 }, { clientX: 200 + d / 2, clientY: 400 }];

  box.dispatchEvent({ type: 'touchstart', touches: two(100) });
  box.dispatchEvent({ type: 'touchmove', touches: two(300), preventDefault() {} });
  assert.ok(Number(slide.dataset.scale) > 2, 'pinching out did not enlarge it');
  assert.equal(Math.round(parseFloat(fullImage.style.width)), 1176, 'zoom must render more pixels than the fitted image');
  assert.equal(Math.round(parseFloat(fullImage.style.height)), 1176);
  assert.ok(!/scale\(/.test(fullImage.style.transform), 'zoom only magnified a small compositor texture');
  box.dispatchEvent({ type: 'touchend', touches: [] });

  box.dispatchEvent({ type: 'touchstart', touches: [{ clientX: 200, clientY: 400 }] });
  box.dispatchEvent({ type: 'touchmove', touches: [{ clientX: 260, clientY: 430 }], preventDefault() {} });
  assert.equal(slide.dataset.ox, '60', 'a zoomed picture cannot be moved');
  box.dispatchEvent({ type: 'touchend', touches: [] });

  box.dispatchEvent({ type: 'touchstart', touches: two(300) });
  box.dispatchEvent({ type: 'touchmove', touches: two(60), preventDefault() {} });
  box.dispatchEvent({ type: 'touchend', touches: [] });
  assert.equal(slide.dataset.scale, '1', 'pinching back in did not restore it');
  assert.ok(!slide.classList.contains('zoomed'));
  assert.equal(fullImage.style.width, '', 'zoom reset left the enlarged width behind');
  assert.equal(fullImage.style.height, '');
});

test('the dots follow the strip, and tapping one moves it', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');

  const strip = m.find('#formshots'), dots = m.all('#formdots button');
  assert.ok(dots.length > 1, 'a strip of several pictures has no dots to say so');
  assert.equal(dots.length, m.all('#formshots img').length);
  assert.equal(dots[0].getAttribute('aria-current'), 'true');

  // tapping the second dot moves the strip to the second picture
  await m.tap('#formdots button[data-i="1"]');
  assert.equal(strip.scrollLeft, strip.clientWidth, 'tapping a dot did not move the strip');

  // and swiping the strip moves the dots, which is what makes a swipe legible
  strip.dispatchEvent({ type: 'scroll' });
  assert.equal(m.all('#formdots button')[1].getAttribute('aria-current'), 'true',
               'the dots did not follow the strip');
  assert.equal(m.all('#formdots button')[0].getAttribute('aria-current'), 'false');
});

test('the project page gallery answers its own dots too', async () => {
  const m = await mount();
  await m.sync();
  const p = await m.seed({ title: 'Moon Eater', status: 'started', shop: 'dac', dac_handle: 'moon-eater' });
  await m.go('#/p/' + p.id);
  const strip = m.find('#shots');
  assert.ok(m.all('#dots button').length > 1, 'the project page shows no dots for its gallery');
  await m.tap('#dots button[data-i="1"]');
  assert.equal(strip.scrollLeft, strip.clientWidth, 'a dot on the project page did nothing');
  strip.dispatchEvent({ type: 'scroll' });
  assert.equal(m.all('#dots button')[1].getAttribute('aria-current'), 'true');
});

test('the catalogue is pulled down from anywhere on the screen, not just the list', async () => {
  const m = await mount();
  await m.sync();
  await m.go('#/browse');
  const at = (y) => ({ clientX: 120, clientY: y });

  // the top of the catalogue is search box, shop chips and filters — starting
  // the pull there is the natural thing to do, and it was doing nothing
  const chip = m.find('.chiprow .chip');
  chip.dispatchEvent({ type: 'touchstart', touches: [at(100)] });
  chip.dispatchEvent({ type: 'touchmove', touches: [at(180)], preventDefault() {} });
  assert.equal(m.find('#pulltext').textContent, 'Pull to update');
  chip.dispatchEvent({ type: 'touchmove', touches: [at(260)], preventDefault() {} });
  assert.equal(m.find('#pulltext').textContent, 'Release to update');
  m.find('#pull').dispatchEvent({ type: 'touchcancel' });

  // but dragging the price slider is not a pull
  await m.tap('[data-act="bfilters"]');
  const slider = m.find('#bprice');
  slider.dispatchEvent({ type: 'touchstart', touches: [at(100)] });
  slider.dispatchEvent({ type: 'touchmove', touches: [at(260)], preventDefault() {} });
  assert.equal(m.find('#pulltext').textContent, '', 'dragging the slider started a refresh');
});

test('a kit whose catalogue row lost its picture still shows one', async () => {
  // a shop that has changed its feed since the last sync leaves rows with no
  // image, and the kit was then blank everywhere it appeared
  const blank = {
    id: 7, title: 'Lost Cover', vendor: 'Someone', handle: 'lost-cover',
    product_type: 'Diamond Art Kit', images: [],
    gallery: ['https://cdn.shopify.com/a.jpg', 'https://cdn.shopify.com/b.jpg'],
    variants: [{ title: '20" x 20" (50cm x 50cm) / Round with 30 Colors / 40000', price: '50.00', available: true }]
  };
  const m = await mount({ products: [blank] });
  await m.sync();
  const row = await m.api('/catalogue/product?shop=dac&handle=lost-cover');
  assert.ok(row && row.image, 'the shop was never asked for the picture');

  const p = await m.seed({ title: 'Lost Cover', status: 'started', shop: 'dac', dac_handle: 'lost-cover' });
  await m.go('#/p/' + p.id);
  assert.ok(m.all('.hero .shots img').length >= 2, 'the project page still has no pictures');

  await m.go('#/p/' + p.id + '/edit');
  assert.ok(m.all('#formshots img').length >= 2, 'the form still has no pictures');
});

test('coming back from a project lands where you left the logbook', async () => {
  const m = await mount();
  const ids = [];
  for (let i = 0; i < 12; i++) ids.push((await m.seed({ title: 'Kit ' + i, status: 'received' })).id);
  await m.go('#/');

  const list = () => m.find('.screen .scroll');
  list().scrollTop = 640;
  await m.go('#/p/' + ids[6]);
  assert.equal(list().scrollTop, 0, 'a project should open at its top');

  await m.go('#/');
  assert.equal(list().scrollTop, 640, 'the logbook came back at the top');

  // a project you have scrolled through also opens where you left it
  await m.go('#/p/' + ids[6]);
  list().scrollTop = 220;
  await m.go('#/');
  await m.go('#/p/' + ids[6]);
  assert.equal(list().scrollTop, 220, 'the project came back at the top');

  // but a project you have never opened starts at the top
  await m.go('#/p/' + ids[9]);
  assert.equal(list().scrollTop, 0);
});

test('the catalogue keeps your place, and loses it when the filters change', async () => {
  const m = await mount();
  await m.sync();
  await m.go('#/browse');
  const body = () => m.find('#browsebody');
  body().scrollTop = 500;

  await m.tap('[data-act="pickcat"]');          // into New project
  await m.until(() => globalThis.location.hash !== '#/browse');
  await m.go('#/browse');
  assert.equal(body().scrollTop, 500, 'the catalogue came back at the top');

  await m.tap('[data-act="bfilters"]');
  await m.tap('[data-act="bshape"][data-k="Round"]');
  assert.equal(body().scrollTop, 0, 'a different set of kits kept the old place');
});

test('the logbook can be filtered and sorted, not just searched', async () => {
  const m = await mount();
  // this file's store is one database shared by every test in it, so a test
  // that counts what is on screen has to start from a known logbook
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await m.seed({ title: 'Big Round DAC', status: 'received', shop: 'dac',
                 shape: 'Round', width_in: 32, height_in: 24, rating: 5, drills: 90000 });
  await m.seed({ title: 'Small Square DAC', status: 'received', shop: 'dac',
                 shape: 'Square', width_in: 12, height_in: 12, rating: 2, drills: 9000 });
  await m.seed({ title: 'Mystical Round', status: 'received', shop: 'mdd',
                 shape: 'Round', width_in: 20, height_in: 16, rating: 4, drills: 40000 });
  await m.go('#/');
  const titles = () => m.all('.card .name').map((n) => n.textContent);
  const count = () => m.find('#lbcount').textContent.trim();
  assert.equal(count(), '3 projects');

  await m.tap('[data-act="lbfilters"]');
  assert.ok(m.find('[data-act="lbsort"]'), 'the panel did not open');

  // shop
  await m.tap('[data-act="lbshop"][data-k="mdd"]');
  assert.deepEqual(titles(), ['Mystical Round']);
  await m.tap('[data-act="lbshop"][data-k="mdd"]');   // tapping it again turns it off
  assert.equal(count(), '3 projects');

  // shape, and size, and rating
  await m.tap('[data-act="lbshape"][data-k="Square"]');
  assert.deepEqual(titles(), ['Small Square DAC']);
  await m.tap('[data-act="lbshape"][data-k="Square"]');
  await m.tap('[data-act="lbsize"][data-k="sml"]');
  assert.deepEqual(titles(), ['Small Square DAC']);
  await m.tap('[data-act="lbsize"][data-k="sml"]');
  await m.tap('[data-act="lbrating"][data-k="4"]');
  assert.deepEqual(titles().sort(), ['Big Round DAC', 'Mystical Round']);

  // the badge counts what is on, and Clear all turns the lot off
  assert.equal(m.find('[data-act="lbfilters"] .n').textContent, '1');
  await m.tap('[data-act="lbsort"][data-k="name"]');
  assert.equal(m.find('[data-act="lbfilters"] .n').textContent, '2');
  await m.tap('[data-act="lbclear"]');
  assert.equal(count(), '3 projects');
  assert.equal(m.find('[data-act="lbfilters"] .n'), null, 'the badge outlived the filters');

  // sorting applies inside a section
  await m.tap('[data-act="lbsort"][data-k="name"]');
  assert.deepEqual(titles(), ['Big Round DAC', 'Mystical Round', 'Small Square DAC']);
  await m.tap('[data-act="lbsort"][data-k="drills"]');
  assert.deepEqual(titles(), ['Big Round DAC', 'Mystical Round', 'Small Square DAC']);
  await m.tap('[data-act="lbsort"][data-k="rating"]');
  assert.deepEqual(titles(), ['Big Round DAC', 'Mystical Round', 'Small Square DAC']);
});

for (const width of [390, 1028]) {
  test(`artist filtering and collected-artist links work at ${width}px`, async () => {
    const m = await mount({ width });
    await emptyLogbook(m);
    const waiting = await m.seed({ title: 'Dragon Library', artist: 'Randal Spangler', status: 'received', shape: 'Square', drills: 1000, shop: 'dac', date_ordered: '2026-01-01' });
    await m.seed({ title: 'Finished Dragon', artist: ' randal spangler ', status: 'completed', shape: 'Round' });
    await m.seed({ title: 'Spangler in the title only', artist: 'Someone Else', status: 'received' });
    await m.seed({ title: 'Unknown Artist', status: 'received' });
    const special = `O'Brien & "Friends" <Studio>`;
    await m.seed({ title: 'Special Artist', artist: special, status: 'received' });
    const titles = () => m.all('.card .name').map((n) => n.textContent).sort();
    const pick = async (value) => {
      const select = m.find('#lbartist');
      select.value = value;
      select.dispatchEvent({ type: 'change' });
      await m.settle();
    };
    await m.go('#/');
    await m.tap('[data-act="lbfilters"]');
    const options = m.all('#lbartist option').map((n) => decodeHtml(n.textContent).toLowerCase());
    assert.deepEqual(options, ['All artists', special, 'Randal Spangler', 'Someone Else'].map((s) => s.toLowerCase()));
    // Opening the native picker must not repaint it before a choice is made.
    const original = m.find('#lbartist');
    await m.tap('#lbartist');
    assert.equal(m.find('#lbartist'), original);
    await pick('Randal Spangler');
    assert.deepEqual(titles(), ['Dragon Library', 'Finished Dragon']);
    assert.equal(m.find('[data-act="lbfilters"] .n').textContent, '1');
    await m.tap('[data-act="lbshape"][data-k="Square"]');
    assert.deepEqual(titles(), ['Dragon Library']);
    await m.tap('[data-act="lbclear"]');
    assert.equal(titles().length, 5);
    assert.equal(m.find('[data-act="lbartistoff"]'), null);
    await pick(special);
    assert.deepEqual(titles(), ['Special Artist']);
    assert.match(decodeHtml(m.find('[data-act="lbartistoff"]').textContent), /O'Brien & "Friends" <Studio>/);
    await pick('');
    assert.equal(titles().length, 5);
    // The shortcut clears an unrelated artist, shape, status and text search.
    await pick(special);
    await m.tap('[data-act="lbshape"][data-k="Square"]');
    await m.tap('[data-act="lbfilters"]');
    await m.tap('[data-act="filter"][data-k="wishlist"]');
    m.find('#q').value = 'no such kit';
    m.find('#q').oninput({ target: m.find('#q') });
    await m.go('#/settings');
    assert.equal(m.all('.tile').length, 0, 'collection totals no longer belong in Settings');
    assert.doesNotMatch(m.screen(), /Most collected artists|Most bought from|Diamond progress/);
    for (const act of ['cur', 'theme', 'backup', 'getpalettes', 'shoptoggle'])
      assert.ok(m.find(`[data-act="${act}"]`), `${act} must stay in Settings`);
    await m.go('#/summary');
    for (const heading of ['Most collected artists', 'Most bought from', 'Diamond progress'])
      assert.ok(m.screen().includes(heading), `${heading} belongs in statistics`);
    assert.match(m.screen(), /projects in your logbook/);
    await m.tap('[data-act="sumyear"][data-k="2026"]');
    assert.doesNotMatch(m.screen(), /Most collected artists|Most bought from|Diamond progress|projects in your logbook/,
      'collection-wide figures must not appear to describe the selected year');
    await m.tap('[data-act="sumyear"][data-k=""]');
    await m.tap('[data-act="artistinlogbook"][data-artist="Randal Spangler"]');
    assert.equal(globalThis.location.hash, '#/');
    assert.deepEqual(titles(), ['Dragon Library', 'Finished Dragon']);
    assert.equal(m.find('#q').value, '');
    assert.equal(m.find('[data-act="lbfilters"] .n').textContent, '1');
    assert.equal(m.find('.lbpanel'), null);
    await m.tap('[data-act="filter"][data-k="received"]');
    assert.deepEqual(titles(), ['Dragon Library']);
    await m.tap(`.card[data-id="${waiting.id}"]`);
    await m.go('#/');
    assert.deepEqual(titles(), ['Dragon Library'], 'returning from a kit lost its artist/status filters');
    await m.tap('[data-act="lbartistoff"]');
    assert.equal(titles().length, 4);
    assert.equal(m.find('[data-act="lbfilters"] .n'), null);
  });
}

for (const width of [390, 1028]) {
  test(`artists still to try counts the owned stash and opens kits at ${width}px`, async () => {
    const m = await mount({ width });
    await emptyLogbook(m);
    await m.go('#/settings');
    assert.equal(m.find('#artists-to-try'), null, 'the checklist belongs in statistics');
    await m.go('#/summary');
    assert.match(m.find('#artists-to-try').textContent, /Add artists to your owned kits/);
    const special = `O'Brien & "Friends" <Studio>`;
    const first = await m.seed({ title: 'First choice', artist: special, status: 'received' });
    await m.seed({ title: 'On the way', artist: ' ' + special.toLowerCase() + ' ', status: 'notReceived' });
    await m.seed({ title: 'Paused', artist: special, status: 'onHold' });
    await m.seed({ title: 'Wish', artist: special, status: 'wishlist' });
    await m.seed({ title: 'Abandoned', artist: special, status: 'abandoned' });
    for (const artist of ['Zulu', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Eta', 'Theta', '__proto__'])
      await m.seed({ title: artist, artist, status: 'received' });
    await m.seed({ title: 'Already tried', artist: 'Finished Artist', status: 'completed', date_completed: '2025-02-01' });
    await m.seed({ title: 'Another by them', artist: ' finished artist ', status: 'started' });
    await m.seed({ title: 'Wish only', artist: 'Wish Artist', status: 'wishlist' });
    await m.seed({ title: 'Abandoned only', artist: 'Abandoned Artist', status: 'abandoned' });
    await m.seed({ title: 'Unknown', artist: '  ', status: 'received' });
    const stats = await m.api('/stats');
    assert.equal(stats.artistsOwned, 11);
    assert.equal(stats.artistsToTry.length, 10, 'the checklist must not be capped at eight');
    assert.deepEqual(stats.artistsToTry[0], { artist: special, n: 3 });
    assert.deepEqual(stats.artistsToTry.slice(1).map(a => a.artist),
      ['Zulu', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Eta', 'Theta', '__proto__'].sort((a, b) => a.localeCompare(b)));
    await m.go('#/summary');
    const rows = m.all('#artists-to-try .artist-row');
    assert.equal(rows.length, 10);
    assert.match(decodeHtml(rows[0].textContent), /O'Brien & "Friends" <Studio>/);
    assert.match(rows[0].textContent, /3 kits/);
    // The minimal DOM leaves HTML entities in attributes; browsers decode them.
    assert.equal(decodeHtml(rows[0].dataset.artist), special);
    rows[0].dataset.artist = decodeHtml(rows[0].dataset.artist);
    await m.tap('#artists-to-try .artist-row');
    assert.equal(globalThis.location.hash, '#/');
    assert.equal(m.all('.card').length, 5, 'opens all records for that artist');
    await m.tap('[data-act="filter"][data-k="received"]');
    assert.deepEqual(m.all('.card .name').map(n => n.textContent), ['First choice']);
    await m.api('/projects/' + first.id, { method: 'PATCH', body: { status: 'completed' } });
    await m.go('#/summary');
    assert.equal(m.all('#artists-to-try .artist-row').length, 9);
    assert.ok(!(await m.api('/stats')).artistsToTry.some(a => a.artist === special));
    await emptyLogbook(m);
    await m.seed({ title: 'Only finish', artist: 'One Artist', status: 'completed' });
    await m.go('#/summary');
    assert.match(m.find('#artists-to-try').textContent, /completed a kit by every artist you own/);
  });
}

/* The filters are a panel you dip into: a tap outside puts them away, and
   only that — a stray tap on a card must not also open it. */
test('a tap outside the filters closes them, without doing anything else', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  const kit = await m.seed({ title: 'Tapped Past', status: 'received', shop: 'dac', shape: 'Round' });
  await m.go('#/');
  await m.tap('[data-act="lbfilters"]');
  assert.ok(m.find('.lbpanel'), 'the panel did not open');

  // a chip inside the panel keeps it open
  await m.tap('.lbpanel [data-act="lbshape"]');
  assert.ok(m.find('.lbpanel'), 'a tap inside the panel closed it');

  // a card outside it closes the panel, and is not opened
  await m.tap(`.card[data-id="${kit.id}"]`);
  assert.equal(m.find('.lbpanel'), null, 'a tap outside did not close the filters');
  assert.equal(globalThis.location.hash, '#/', 'the tap that closed the filters also opened a project');
  // the filter chosen inside it is still on
  assert.match(m.find('[data-act="lbfilters"]').textContent, /1/, 'closing the panel threw the filter away');

  // and once closed, a tap does what it says
  await m.tap(`.card[data-id="${kit.id}"]`);
  assert.equal(globalThis.location.hash, `#/p/${kit.id}`);
});

/* On a tablet, with nothing open, the right-hand pane had nothing to say but
   "pick a project" — so the logbook takes the whole display until a project
   is open beside it. */
test('on a tablet the logbook takes the whole display until a project is opened', async () => {
  const m = await mount({ width: 1000 });
  const kit = await m.seed({ title: 'Wide Open', status: 'received' });
  await m.go('#/');
  assert.ok(m.find('#side'), 'the tablet layout is not in use');
  assert.match(m.find('#app').className, /\bsolo\b/, 'the logbook was squeezed beside an empty pane');
  await m.go(`#/p/${kit.id}`);
  assert.doesNotMatch(m.find('#app').className, /\bsolo\b/, 'a project opened without the list beside it');
  assert.ok(m.find('#side .statusrow'), 'the status chips lost their name');
  await m.go('#/');
  assert.match(m.find('#app').className, /\bsolo\b/, 'closing the project left the empty pane showing');
});

test('the filter panel scrolls itself, and the tablet layout is styled for both states', () => {
  const css = readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');
  const rule = (sel) => { const i = css.indexOf(sel + ' {'); return i < 0 ? '' : css.slice(i, css.indexOf('}', i)); };
  assert.match(rule('.lbpanel'), /overflow-y:\s*auto/, 'the filter panel cannot scroll');
  assert.match(rule('.lbpanel'), /max-height/, 'the filter panel can grow past the screen');
  assert.match(rule('#app.two-pane.solo > #main'), /display:\s*none/, 'the empty pane still shows');
  assert.match(rule('#app.two-pane.solo > #side'), /width:\s*100%/, 'the logbook does not fill the display');
  assert.match(rule('#app.two-pane:not(.solo) > #side .statusrow'), /nowrap/,
               'the status chips still wrap into rows beside a project');
});

test('filtering the logbook puts you back at the top of it', async () => {
  const m = await mount();
  for (let i = 0; i < 12; i++) await m.seed({ title: 'Kit ' + i, status: 'received', shape: i % 2 ? 'Round' : 'Square' });
  await m.go('#/');
  const list = () => m.find('.screen .scroll');
  list().scrollTop = 500;
  await m.tap('[data-act="lbfilters"]');
  await m.tap('[data-act="lbshape"][data-k="Round"]');
  assert.equal(list().scrollTop, 0, 'a smaller list kept a scroll position from a bigger one');
});

/* The summary is arithmetic over dates, and dates are where this app has always
   got things subtly wrong, so the numbers are checked rather than the markup. */
const summarySeed = async (m) => {
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  const big = await m.seed({ title: 'Moon Eater', status: 'completed', drills: 90000,
    width_in: 24, height_in: 32, price: 85, shop: 'dac', artist: 'Yuumei Art',
    date_ordered: '2026-01-05', date_started: '2026-02-01', date_completed: '2026-04-01',
    holds: JSON.stringify([{ held: '2026-02-10', restarted: '2026-03-02' }]) });
  const small = await m.seed({ title: 'Tiny', status: 'completed', drills: 9000,
    width_in: 8, height_in: 8, price: 20, shop: 'dac', artist: 'Yuumei Art',
    date_ordered: '2026-03-01', date_started: '2026-03-10', date_completed: '2026-03-20' });
  // a wish-list kit is not owned, so nothing about it is a fact yet
  await m.seed({ title: 'Wished', status: 'wishlist', drills: 500000, price: 999, width_in: 60, height_in: 60 });
  for (const [id, on, minutes] of [[big.id, '2026-02-02', 120], [big.id, '2026-02-03', 90],
                                   [big.id, '2026-02-04', 60], [small.id, '2026-03-11', 240]])
    await m.api(`/projects/${id}/sessions`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on, minutes }) });
  return { big, small };
};

test('the summary counts what happened, and a wish-list kit is not a fact', async () => {
  const m = await mount();
  const { big } = await summarySeed(m);
  const s = await m.api('/summary');

  assert.equal(s.totals.done, 2);
  assert.equal(s.totals.bought, 2, 'the wish-list kit was counted as owned');
  assert.equal(s.totals.hours, 8.5);
  assert.equal(s.totals.days, 4, 'four distinct days had a session');
  assert.equal(s.totals.streak, 3, '2, 3 and 4 February are a run of three');
  assert.deepEqual(s.totals.spendBy.map(({ currency, total }) => ({ currency, total })),
                   [{ currency: 'GBP', total: 105 }], 'the wished-for £999 was counted as spent');
  assert.equal(s.records.biggestSize.title, 'Moon Eater');
  assert.equal(s.records.smallestSize.title, 'Tiny', 'the wish-list kit won "biggest"');

  // 1 Feb to 1 Apr is 59 days; 20 of them were spent put down
  assert.equal(s.records.longestDays.value, 59);
  assert.equal(s.records.longestDaysNet.value, 39);
  assert.equal(s.records.longestHeld.value, 20);
  assert.equal(s.records.longestDays.id, big.id);
});

test('the summary can be narrowed to a year and to a month', async () => {
  const m = await mount();
  await summarySeed(m);

  const year = await m.api('/summary?year=2026');
  assert.deepEqual(year.years, ['2026']);
  assert.deepEqual(year.months, ['01', '02', '03', '04'], 'only months with something in them');
  assert.equal(year.totals.done, 2);

  const march = await m.api('/summary?year=2026&month=03');
  assert.equal(march.totals.done, 1, 'only Tiny was finished in March');
  assert.equal(march.totals.bought, 1);
  assert.equal(march.totals.hours, 4, 'only the March session counts');
  assert.equal(march.totals.days, 1);
  // The larger painting has 40 active days, including 30 in March.
  assert.equal(march.totals.placed, 9000 + 90000 * 30 / 40);
  assert.equal(march.totals.placementEstimated, true);
  assert.equal(march.records.biggestSize.title, 'Tiny',
               'a record in March should be about March, not the whole stash');

  const february = await m.api('/summary?year=2026&month=02');
  assert.equal(february.totals.done, 0, 'nothing was finished in February');
  assert.equal(february.totals.hours, 4.5, 'but 4.5 hours were worked');
});

test('the summary ranks ten oldest and newest kits by acquisition date within the period', async () => {
  const m = await mount();
  await emptyLogbook(m);
  const ids = [];
  for (let day = 12; day >= 1; day--) {
    const p = await m.seed({ title: `Kit ${day}`, status: ['received', 'started', 'onHold'][day % 3],
      date_ordered: `2026-01-${String(day).padStart(2, '0')}`, date_received: '2026-02-01' });
    ids.unshift(p.id);
  }
  const oldest = await m.seed({ title: 'Delivery only', status: 'received', date_received: '2025-12-01' });
  await m.api('/projects/' + oldest.id, { method: 'PATCH',
    body: JSON.stringify({ date_ordered: null }) });
  const undated = await m.seed({ title: 'Undated', status: 'received' });
  await m.api('/projects/' + undated.id, { method: 'PATCH',
    body: JSON.stringify({ date_ordered: null, date_received: null }) });
  await m.seed({ title: 'Old wish', status: 'wishlist', date_ordered: '2000-01-01' });
  await m.seed({ title: 'New wish', status: 'wishlist', date_ordered: '2099-01-01' });

  const all = await m.api('/summary');
  assert.deepEqual(all.oldestUnfinishedKits.map(x => x.id), [oldest.id, ...ids.slice(0, 9)]);
  assert.deepEqual(all.newestKits.map(x => x.id), ids.slice(2).reverse());
  assert.equal(all.oldestUnfinishedKits[0].date, '2025-12-01');
  assert.equal(all.oldestUnfinishedKits[0].dateType, 'Received');
  assert.equal(all.newestKits[0].date, '2026-01-12');
  assert.equal(all.newestKits[0].dateType, 'Ordered');
  const year = await m.api('/summary?year=2026');
  assert.deepEqual(year.oldestUnfinishedKits.map(x => x.id), ids.slice(0, 10));
  const month = await m.api('/summary?year=2025&month=12');
  assert.deepEqual(month.oldestUnfinishedKits.map(x => x.id), [oldest.id]);
  assert.deepEqual(month.newestKits.map(x => x.id), [oldest.id]);
  const empty = await m.api('/summary?year=2026&month=02');
  assert.deepEqual(empty.oldestUnfinishedKits, []);
  assert.deepEqual(empty.newestKits, []);

  // In-hand rankings must filter before taking ten, even when excluded kits
  // would otherwise take both ends of the list.
  for (const status of ['notReceived', 'completed', 'abandoned', 'gifted', 'destashed']) {
    for (const date_ordered of ['2000-01-01', '2099-01-01']) {
      await m.seed({ title: `${status} ${date_ordered}`, status, date_ordered });
    }
  }
  const unfinished = await m.api('/summary');
  assert.deepEqual(unfinished.oldestUnfinishedKits.map(x => x.id), [oldest.id, ...ids.slice(0, 9)]);
  assert.deepEqual(unfinished.newestUnfinishedKits.map(x => x.id), ids.slice(2).reverse());
  const unfinishedYear = await m.api('/summary?year=2026');
  assert.deepEqual(unfinishedYear.oldestUnfinishedKits.map(x => x.id), ids.slice(0, 10));
  const unfinishedMonth = await m.api('/summary?year=2025&month=12');
  assert.deepEqual(unfinishedMonth.oldestUnfinishedKits.map(x => x.id), [oldest.id]);
  assert.deepEqual(unfinishedMonth.newestUnfinishedKits.map(x => x.id), [oldest.id]);
  assert.deepEqual(empty.newestUnfinishedKits, []);
});

for (const width of [390, 1028]) {
  test(`oldest and newest kit rows open their kits at ${width}px`, async () => {
    const m = await mount({ width });
    await emptyLogbook(m);
    await m.go('#/summary');
    assert.ok(!m.text().includes('10 oldest unfinished kits'), 'empty lists should be hidden');
    const older = await m.seed({ title: 'Older canvas', status: 'received', date_ordered: '2025-01-01' });
    const newer = await m.seed({ title: 'Newer canvas', status: 'received', date_ordered: '2026-01-01' });
    for (const [heading, expected] of [
      ['10 newest kits', newer],
      ['10 oldest unfinished kits', older], ['10 newest unfinished kits', newer]
    ]) {
      await m.go('#/summary');
      const section = m.all('h3').find(el => el.textContent === heading).parentElement;
      const rows = section.querySelectorAll('button[data-go]');
      assert.equal(rows.length, 2);
      assert.equal(rows[0].getAttribute('data-go'), `#/p/${expected.id}`);
      assert.ok(rows[0].textContent.includes(expected.title));
      assert.match(rows[0].textContent, /01 Jan 202[56]/);
      rows[0].dispatchEvent({ type: 'click' });
      await m.settle();
      assert.equal(globalThis.location.hash, `#/p/${expected.id}`);
      assert.ok(!broke(m));
      assert.ok(m.screen().includes(expected.title));
    }
  });
}

test('the summary page shows the figures and narrows when a month is tapped', async () => {
  const m = await mount();
  await summarySeed(m);
  await m.go('#/summary');

  const tiles = () => m.all('.tile').map((t) => t.textContent.replace(/\s+/g, ' ').trim());
  assert.ok(tiles().some((t) => /2paintings finished/.test(t)), tiles().join(' | '));
  assert.ok(m.all('.panel .row').length > 8, 'the records are missing');

  // every record opens the canvas it is about
  const row = m.find('.panel .row[data-go]');
  assert.match(row.getAttribute('data-go'), /^#\/p\/\d+$/);

  await m.tap('[data-act="sumyear"][data-k="2026"]');
  assert.ok(m.find('[data-act="summonth"][data-k="03"]'), 'the month chips did not appear');
  await m.tap('[data-act="summonth"][data-k="03"]');
  assert.ok(tiles().some((t) => /1paintings finished/.test(t)), tiles().join(' | '));

  // and back out again
  await m.tap('[data-act="sumyear"][data-k=""]');
  assert.equal(m.find('[data-act="summonth"]'), null, 'All time should have no months');
  assert.ok(tiles().some((t) => /2paintings finished/.test(t)));
});

test('deleting a project takes its sessions with it', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  const p = await m.seed({ title: 'Doomed', status: 'started' });
  await m.api(`/projects/${p.id}/sessions`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: '2026-05-01', minutes: 300 }) });
  assert.equal((await m.api('/summary')).totals.hours, 5);

  await m.api('/projects/' + p.id, { method: 'DELETE' });
  // hours worked on a canvas you deleted are not hours you worked
  assert.equal((await m.api('/summary')).totals.hours, 0);
  assert.equal((await m.api('/summary')).totals.days, 0);
});

/* Some shops publish the canvas size, diamond count and colour count on the
   product page and nowhere in the feed. Fetching that page for every kit at
   sync time would add megabytes to every sync, so it happens once, for a kit
   you actually own. */
const SPEC_HTML = `<ul>
  <li><b>Diamond Amount:</b> 95,200</li>
  <li><b>Image Size:</b> 60cm x 85cm (23.6" x 33.5")</li>
  <li><b>Color Amount:</b> 80 Colors Including 3 AB, 5 Shimmer, 2 Metallic</li></ul>`;
/* Each test gets its own handle. The whole file shares one database, and a
   catalogue row that another test has already filled in and had cached is
   indistinguishable from one this test's own fetch filled in — which is how a
   test asserting that an empty page yields nothing came back with 95,200. */
let muniN = 0;
/* Stand the shop up from a known state. A catalogue sync skips shops that are
   switched off, and every test in this file shares one database — so a shop
   another test disabled would simply never sync here, leaving no catalogue row
   and a test comparing fields on an object that was never a row. */
const muniMount = async (product) => {
  const m = await mount({ products: [product], shop: 'muni' });
  await m.api('/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ excluded: [] }) });
  await m.sync();
  const [row] = await m.api('/catalogue/browse?shop=muni&limit=5');
  assert.ok(row, 'the shop did not sync, so nothing below is about what it says it is');
  return m;
};
const muniProduct = (over = {}) => ({
  id: 42, title: "'The Underwater Castle' by Femke Deborah, Diamond Painting Canvas Kit (128)",
  vendor: 'Vancy Arts', handle: 'underwater-castle-' + (++muniN),
  product_type: 'Diamond Painting Kit',
  tags: ['square', 'square drill'], specHtml: SPEC_HTML,
  images: [{ src: 'https://cdn.shopify.com/a.jpg' }],
  variants: [{ title: 'Default Title', price: '85.00', available: true }], ...over
});

test('a kit whose spec is only on the shop page gets it when you own it', async () => {
  const kit = muniProduct();
  const m = await muniMount(kit);

  /* Ask for this shop by name. An earlier test walks Settings and taps every
     control, which switches shops off, and that preference outlives it in the
     one database this file shares — so an unqualified browse can legitimately
     come back empty and has nothing to do with what is being tested here. */
  const listed = await m.api('/catalogue/browse?shop=muni&limit=5');
  assert.equal(listed.length, 1, 'the catalogue did not come back');
  assert.equal(listed[0].width_in, null, 'the feed itself carries no size');
  assert.equal(listed[0].drills, null);

  const row = await m.api('/catalogue/product?shop=muni&handle=' + kit.handle);
  assert.equal(row.width_in, 23.6, 'the inches on the page are used rather than converted from cm');
  assert.equal(row.height_in, 33.5);
  assert.equal(row.drills, 95200);
  assert.equal(row.colors, 80);
  assert.equal(row.special, '3 AB, 5 Shimmer, 2 Metallic');
  assert.equal(row.spec_checked, 1, 'the answer should be remembered, not asked for twice');
});

test('the backfill fills owned projects and never overwrites what you typed', async () => {
  const kit = muniProduct();
  const m = await muniMount(kit);
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });

  const mine = await m.seed({ title: 'The Underwater Castle', status: 'started',
                              shop: 'muni', dac_handle: kit.handle });
  // a count you corrected by hand is yours and must survive
  const typed = await m.seed({ title: 'Corrected', status: 'started', shop: 'muni',
                               dac_handle: kit.handle, drills: 1234, colors: 7 });
  await m.sync();

  const filled = await m.api('/projects/' + mine.id);
  assert.equal(filled.drills, 95200, 'the blank project was not filled in');
  assert.equal(filled.width_in, 23.6);
  assert.equal(filled.colors, 80);

  const kept = await m.api('/projects/' + typed.id);
  assert.equal(kept.drills, 1234, 'a hand-typed diamond count was overwritten');
  assert.equal(kept.colors, 7);
  assert.equal(kept.width_in, 23.6, 'the fields that were empty should still be filled');
});

test('a shop page with nothing on it is not asked about twice', async () => {
  const kit = muniProduct({ specHtml: '<html><body>nothing here</body></html>' });
  const m = await muniMount(kit);
  const row = await m.api('/catalogue/product?shop=muni&handle=' + kit.handle);
  /* A real catalogue row carries the kit's title; the fallback for a handle the
     catalogue does not have carries a null one. Asserting the title pins that
     this came from the catalogue rather than from the shop, which is what fails
     when the in-memory copy has been emptied by a sync and not rebuilt. */
  assert.equal(row.title, 'The Underwater Castle', 'this did not come from the catalogue');
  assert.equal(row.drills, null);
  assert.equal(row.spec_checked, 1, 'an empty page must still be marked as read');
});

test('a counted diamond number stops being an estimate', async () => {
  const kit = muniProduct();
  const m = await muniMount(kit);
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });

  // a linked kit now takes the shop's own count as it is created
  const p = await m.seed({ title: 'Linked', status: 'started', shop: 'muni', dac_handle: kit.handle });
  assert.equal(p.drills, 95200, 'the count on the shop page did not come across');
  assert.ok(!p.drills_estimated);

  /* An older build left projects carrying an estimate and no real count. The
     backfill still has to replace one when the shop turns out to publish it. */
  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drills: null, drills_estimated: 1 }) });
  await m.sync();
  const after = await m.api('/projects/' + p.id);
  assert.equal(after.drills, 95200);
  assert.ok(!after.drills_estimated, 'a counted number is not an estimate');
});

/* Each record carries the scope that suits it rather than the page carrying one
   for all of them: "the dearest kit I finished" is not a question anybody asks.
   And a record with nothing to say is left out rather than shown empty. */
test('records use the scope that suits them, and empty ones are left out', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  // the biggest and dearest canvas you own is not one you have finished
  await m.seed({ title: 'Huge Unfinished', status: 'started', drills: 200000,
                 width_in: 40, height_in: 50, price: 200, date_ordered: '2026-01-02' });
  await m.seed({ title: 'Finished Medium', status: 'completed', drills: 50000,
                 width_in: 20, height_in: 24, price: 60, date_ordered: '2026-02-01',
                 date_started: '2026-02-05', date_completed: '2026-03-05' });

  const s = await m.api('/summary');
  // the stash records are about everything owned
  assert.equal(s.records.biggestSize.title, 'Huge Unfinished');
  assert.equal(s.records.dearest.title, 'Huge Unfinished');
  // the finished ones are about what you finished
  assert.equal(s.records.biggestFinished.title, 'Finished Medium');
  assert.equal(s.records.mostDiamondsFinished.title, 'Finished Medium');
  assert.equal(s.heldAmongFinished, 0, 'nothing was ever put down');

  await m.go('#/summary');
  const labels = () => m.all('.panel .row').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
  const shown = labels().join(' | ');

  // nothing here was ever put down, so the "not counting time put down"
  // variants would only repeat the plain ones
  assert.ok(!/not counting time put down/i.test(shown), shown);
  // one finished canvas, so the longest and quickest collapse to one line
  assert.ok(/Start to finish/.test(shown), shown);

  // no sessions were logged, so there is nothing to say about time at the board
  assert.ok(!/Longest single sitting/.test(shown), shown);
  // and no tile claims zero hours
  const tiles = m.all('.tile').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
  assert.ok(!tiles.some((x) => /^0/.test(x)), tiles.join(' | '));
  assert.ok(!tiles.some((x) => /hours logged/.test(x)), 'an empty hours tile was shown');

  // the scope switch is gone
  assert.equal(m.find('[data-act="sumscope"]'), null);
});

test('once a canvas has been put down, both readings of the time appear', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await m.seed({ title: 'Paused', status: 'completed', drills: 40000, width_in: 20, height_in: 20,
                 date_ordered: '2026-01-01', date_started: '2026-01-10', date_completed: '2026-04-10',
                 holds: JSON.stringify([{ held: '2026-02-01', restarted: '2026-03-01' }]) });
  const s = await m.api('/summary');
  assert.equal(s.heldAmongFinished, 1);
  assert.equal(s.records.longestDays.value, 90);
  assert.equal(s.records.longestDaysNet.value, 62);

  await m.go('#/summary');
  const shown = m.all('.panel .row').map((x) => x.textContent.replace(/\s+/g, ' ').trim()).join(' | ');
  assert.ok(/[Nn]ot counting time put down/.test(shown), shown);
});

test('the way into the summary is a card, not a stretched button', async () => {
  const m = await mount();
  await m.go('#/settings');
  const card = m.find('.navcard');
  assert.ok(card, 'no way into the summary from Settings');
  assert.equal(card.getAttribute('data-go'), '#/summary');
  assert.equal(m.find('.btn.ghost.wide[data-go="#/summary"]'), null,
               'the full-width button put its label at one edge and its chevron at the other');
});

test('a most-and-least pair that lands on one canvas becomes one line', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  // one finished canvas: biggest and smallest are the same fact twice
  await m.seed({ title: 'Only One', status: 'completed', drills: 90000, width_in: 30, height_in: 40,
                 price: 120, date_ordered: '2026-01-01', date_started: '2026-02-01',
                 date_completed: '2026-05-01' });
  await m.seed({ title: 'Still Going', status: 'started', drills: 40000, width_in: 20, height_in: 20,
                 price: 50, date_ordered: '2026-01-05' });
  await m.go('#/summary');
  const rows = m.all('.panel .row').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
  const finished = rows.filter((x) => /Only One/.test(x));

  assert.ok(finished.some((x) => /^Canvas /.test(x)), rows.join(' | '));
  assert.ok(!finished.some((x) => /^Smallest /.test(x)),
            'the only finished canvas was named as both biggest and smallest');
  assert.ok(!rows.some((x) => /^Fewest diamonds Only One/.test(x)), rows.join(' | '));

  // but the stash has two, so its pairs stay pairs
  assert.ok(rows.some((x) => /^Biggest /.test(x)), rows.join(' | '));
  assert.ok(rows.some((x) => /^Smallest /.test(x)), rows.join(' | '));
});

test('money is never added across currencies', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await m.seed({ title: 'Pounds One', status: 'received', price: 80, currency: 'GBP',
                 drills: 40000, date_ordered: '2026-01-02' });
  await m.seed({ title: 'Pounds Two', status: 'received', price: 60, currency: 'GBP',
                 drills: 60000, date_ordered: '2026-01-03' });
  await m.seed({ title: 'Dollars', status: 'received', price: 90, currency: 'USD',
                 drills: 30000, date_ordered: '2026-01-04' });

  const s = await m.api('/summary');
  // £140 and $90 are two facts, not one number
  assert.deepEqual(s.totals.spendBy.map(({ currency, total }) => ({ currency, total })),
                   [{ currency: 'GBP', total: 140 }, { currency: 'USD', total: 90 }]);
  assert.equal(s.totals.spend, undefined, 'a single mixed-currency total should not exist');
  assert.equal(s.mainCurrency, 'GBP');
  assert.equal(s.currencies, 2);

  // the $90 kit is the largest number, but it is not the dearest thing in pounds
  assert.equal(s.records.dearest.title, 'Pounds One');
  assert.equal(s.records.dearest.currency, 'GBP');
  assert.equal(s.records.bestValue.title, 'Pounds Two');

  await m.go('#/summary');
  const tiles = m.all('.tile').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
  const spent = tiles.find((x) => /spent/.test(x));
  assert.match(spent, /£140\.00/);
  assert.match(spent, /\$90\.00/, 'the dollars were folded into the pounds');
  assert.ok(!/£230/.test(spent), 'currencies were added together');

  const rows = m.all('.panel .row').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
  assert.ok(rows.some((x) => /Dearest .*£80\.00/.test(x)), rows.join(' | '));
});

/* Collection stats and the summary answer the same questions from the same rows. They
   were written months apart and drifted once already over currency, so they are
   held together here rather than by hoping. */
test('Collection stats and the summary agree on the same collection', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await m.seed({ title: 'Wished', status: 'wishlist', price: 999, drills: 500000 });
  await m.seed({ title: 'Waiting', status: 'notReceived', price: 60, drills: 40000, date_ordered: '2026-01-02' });
  await m.seed({ title: 'Going', status: 'started', price: 70, drills: 100000, progress: 30,
                 date_ordered: '2026-02-02', date_started: '2026-02-10' });
  await m.seed({ title: 'Dollars', status: 'received', price: 90, currency: 'USD', drills: 30000,
                 date_ordered: '2026-03-02' });
  await m.seed({ title: 'Done', status: 'completed', price: 100, drills: 90000,
                 date_ordered: '2026-01-05', date_started: '2026-02-01', date_completed: '2026-04-01' });

  const stats = await m.api('/stats');
  const s = await m.api('/summary');
  assert.equal(s.totals.done, stats.completed, 'completed count');
  assert.equal(s.totals.bought, stats.projects - stats.wishlist, 'owned count');
  assert.equal(s.totals.placed, stats.placed, 'diamonds placed');
  assert.equal(s.totals.remaining, stats.remaining, 'diamonds still to place');
  assert.deepEqual(s.totals.spendBy, stats.spendBy, 'spend, per currency');
});

test('a project with no order date is accounted for rather than quietly dropped', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await m.seed({ title: 'Dated', status: 'received', price: 40, drills: 10000, date_ordered: '2026-02-02' });
  /* A project created now gets the dates its status implies, so an undated one
     has to be made the way older builds left them: dates cleared afterwards. */
  const undated = await m.seed({ title: 'No date at all', status: 'received', price: 60, drills: 20000 });
  await m.api('/projects/' + undated.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  const all = await m.api('/summary');
  const year = await m.api('/summary?year=2026');
  assert.equal(all.totals.bought, 2);
  assert.equal(year.totals.bought, 1, 'the undated project belongs to no year');
  assert.equal(year.totals.undated, 1);

  // and the page says so, because otherwise the year simply fails to add up
  await m.go('#/summary');
  await m.tap('[data-act="sumyear"][data-k="2026"]');
  assert.match(m.screen(), /no order or delivery date/);
  // said on All time as well, because a logbook with nothing dated has no year
  // chips at all and would never be offered the fix
  await m.tap('[data-act="sumyear"][data-k=""]');
  assert.match(m.screen(), /no order or delivery date/);

  // but not once there is nothing missing
  await m.api('/projects/backfill-dates', { method: 'POST' });
  await m.go('#/summary');
  assert.ok(!/no order or delivery date/.test(m.screen()));
});

/* A period has to be applied with the date that belongs to the fact. Time put
   down is measured by when it was put down; time at the board by when you sat
   at it. Scoping either by the order date made a year name one canvas and all
   time name another, on the same data. */
test('a hold is counted in the year it happened, not the year the kit was bought', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });

  // bought in 2025, put down for three weeks during 2026
  await m.seed({ title: 'Bought Earlier', status: 'started', drills: 50000,
                 date_ordered: '2025-06-01', date_started: '2025-07-01',
                 holds: JSON.stringify([{ held: '2026-03-01', restarted: '2026-03-22' }]) });
  // bought in 2026, put down for nine days
  await m.seed({ title: 'Bought In Year', status: 'started', drills: 40000,
                 date_ordered: '2026-01-05', date_started: '2026-02-01',
                 holds: JSON.stringify([{ held: '2026-05-01', restarted: '2026-05-10' }]) });

  const year = await m.api('/summary?year=2026');
  assert.equal(year.records.longestHeld.title, 'Bought Earlier',
               'the longest hold in 2026 was on a kit bought in 2025');
  assert.equal(year.records.longestHeld.value, 21);
  assert.equal(year.totals.everHeld, 2, 'both were put down during 2026');

  const all = await m.api('/summary');
  assert.equal(all.records.longestHeld.title, 'Bought Earlier');

  // a hold that happened entirely in another year is not in this one
  const other = await m.api('/summary?year=2025');
  assert.equal(other.totals.everHeld, 0);
  assert.equal(other.records.longestHeld, null);
});

test('time at the board is measured by when you sat at it', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  const old = await m.seed({ title: 'Old Kit', status: 'started', drills: 50000, date_ordered: '2025-01-01' });
  const fresh = await m.seed({ title: 'New Kit', status: 'started', drills: 40000, date_ordered: '2026-01-01' });
  // the kit bought in 2025 got far more hours during 2026
  for (const [id, on, minutes] of [[old.id, '2026-04-01', 300], [old.id, '2026-04-02', 240],
                                   [fresh.id, '2026-04-03', 60], [old.id, '2025-05-01', 600]])
    await m.api(`/projects/${id}/sessions`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on, minutes }) });

  const year = await m.api('/summary?year=2026');
  assert.equal(year.records.mostHours.title, 'Old Kit', 'hours were scoped by the order date');
  assert.equal(year.records.mostHours.value, 9, 'only the 2026 sessions count');
  assert.equal(year.records.mostSessions.value, 2);
  assert.equal(year.records.longestSession.value, 300);

  // and the 2025 sitting belongs to 2025
  const before = await m.api('/summary?year=2025');
  assert.equal(before.records.longestSession.value, 600);
  assert.equal(before.records.mostHours.value, 10);
});

/* Only the current percentage was ever kept, so "diamonds placed in March" had
   no answer. Every change to a project's progress is recorded now. */
test('moving a project on records what was placed and when', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  const p = await m.seed({ title: 'Working', status: 'started', drills: 100000, progress: 0,
                           date_ordered: '2026-01-01', date_started: '2026-01-10' });
  const move = (progress) => m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ progress }) });

  await move(20);
  await move(35);
  const s = await m.api('/summary');
  assert.ok(s.totals.historyFrom, 'nothing was recorded');

  // 35% of 100,000 was placed, in two goes
  const today = new Date().toISOString().slice(0, 10);
  const month = await m.api(`/summary?year=${today.slice(0, 4)}&month=${today.slice(5, 7)}`);
  assert.equal(month.totals.placed, 35000);

  // and going backwards is not a placement
  await move(30);
  const after = await m.api(`/summary?year=${today.slice(0, 4)}&month=${today.slice(5, 7)}`);
  assert.equal(after.totals.placed, 30000, 'undoing progress should take it back off');
});

test('a canvas finished before any history existed is shared across its active months', async () => {
  const m = await mount();
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  // seeded straight to completed, the way an import or an older build leaves it
  await m.seed({ title: 'Old Finish', status: 'completed', drills: 60000,
                 date_ordered: '2026-01-01', date_started: '2026-01-05', date_completed: '2026-03-20' });
  const march = await m.api('/summary?year=2026&month=03');
  const jan = await m.api('/summary?year=2026&month=01');
  const feb = await m.api('/summary?year=2026&month=02');
  assert.equal(jan.totals.placed, 21600);
  assert.equal(feb.totals.placed, 22400);
  assert.equal(march.totals.placed, 16000);
  assert.equal((await m.api('/summary?year=2026')).totals.placed, 60000);
});

test('progress history goes with the project when it is deleted', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  const p = await m.seed({ title: 'Doomed', status: 'started', drills: 50000, progress: 0 });
  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ progress: 50 }) });
  const today = new Date().toISOString().slice(0, 10);
  const q = `?year=${today.slice(0, 4)}&month=${today.slice(5, 7)}`;
  assert.equal((await m.api('/summary' + q)).totals.placed, 25000);

  await m.api('/projects/' + p.id, { method: 'DELETE' });
  assert.equal((await m.api('/summary' + q)).totals.placed, 0,
               'diamonds placed on a canvas you deleted are not diamonds you placed');
});

/* A backup is only a backup if it holds everything that cannot be fetched
   again. Anything new the app starts keeping has to be added to it, or listed
   here as something a sync rebuilds — this test is what makes that a decision
   rather than an oversight. */
test('everything the app keeps is either in the backup or rebuilt by a sync', () => {
  const store = readFileSync(new URL('../app/local/store.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
  const backup = app.slice(app.indexOf("act === 'backup'"), app.indexOf("act === 'export'"));

  // the stores a logbook is kept in
  const idbSrc = readFileSync(new URL('../app/local/idb.js', import.meta.url), 'utf8');
  const stores = [...idbSrc.matchAll(/createObjectStore\('(\w+)'/g)].map((x) => x[1]);
  const REBUILT = {
    catalogue: 'a catalogue sync downloads it again',
    blobs: 'nothing is kept here; covers and photos are files'
  };
  const IN_BACKUP = { projects: /projects/, photos: /photos/, sessions: /sessions/,
                      progress: /progress/, meta: /prefs|legends|drills|challenges/ };
  for (const s of stores)
    assert.ok(REBUILT[s] || IN_BACKUP[s].test(backup), `the ${s} store is not in the backup`);

  assert.match(backup, /tags:await api\('\/tags'\)/);
  // and the named things inside meta, which is a store of odds and ends
  const keys = [...store.matchAll(/idb\.get\('meta',\s*'(\w+)'\)/g),
                ...store.matchAll(/idb\.put\('meta',[^;]*?,\s*'(\w+)'\)/g)].map((x) => x[1]);
  const REBUILT_META = {
    synced: 'when each shop was last synced; the next sync says so again',
    timer: 'a session running right now, on this phone',
    dacTrial: 'whether the first DAC run has happened, for this phone',
    sessionsMigrated: 'a one-off migration flag',
    dacSection: 'the name of the bit of a DAC page that holds the colours; learnt again on the next fetch'
  };
  const CARRIED = { queue: /queue:await api\('\/queue'\)/, spares: /spares:await api\('\/spares'\)/, prefs: /prefs/, legends: /legends/, drills: /drills/, challenges: /challenges/ };
  for (const k of new Set(keys))
    assert.ok(REBUILT_META[k] || CARRIED[k]?.test(backup),
              `meta.${k} is neither backed up nor listed as something a sync rebuilds`);
});

/* A photo is the one thing in a logbook that cannot be downloaded again, so
   the backup carries it exactly as it was taken — not a shrunken copy. */
test('a backup carries photos whole, with your own covers, settings and colour lists', async () => {
  const m = await mount();
  await emptyLogbook(m);
  const p = await m.seed({ title: 'Photographed', status: 'started' });
  // a photo far bigger than the 1600px copies the old backup wrote
  const big = Buffer.alloc(300 * 1024, 7);
  await m.api(`/projects/${p.id}/photos`, { method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' }, body: big.buffer });
  // and that photo made the cover, which no catalogue can hand back
  const mine = (await m.api('/projects/' + p.id)).photos[0];
  await m.api(`/projects/${p.id}/cover`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo: mine.file }) });
  await m.api('/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currency: 'USD' }) });
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [{ variant: '77', owned: true,
      colors: { status: 'available', codes: ['310', '3865'] } }] } }) });

  await m.go('#/settings');
  await m.tap('[data-act="backup"]');
  await m.until(() => m.downloads.some((d) => d.name === 'dazzle-diary-backup.json'));
  const file = JSON.parse(m.downloads.find((d) => d.name === 'dazzle-diary-backup.json').text);

  assert.equal(file.photos.length, 1, 'the backup has no photos');
  assert.equal(Buffer.from(file.photos[0].data, 'base64').length, big.length,
               'the backup shrank the photo');
  assert.equal(file.covers.length, 1, 'a cover you set yourself was left out of the backup');
  assert.match(file.covers[0].file, /^own-/);
  assert.equal(Buffer.from(file.covers[0].data, 'base64').length, big.length,
               'the cover you set yourself was shrunk');
  assert.equal(file.prefs.currency, 'USD', 'your settings were left out of the backup');
  assert.deepEqual(file.legends['77'].codes.map((c) => c.code), ['310', '3865'],
                   'the drill colours were left out of the backup');
  assert.ok(file.drills, 'DAC\'s drill list was left out of the backup');
  await idbDirect.del('meta', 'legends');     // the colour lists are shared between tests
});

test('restoring brings back your own cover, your settings and your colour lists', async () => {
  const m = await mount();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'legends');
  const file = {
    version: 4,
    projects: [{ id: 9, title: 'From the backup', status: 'started', cover: 'own-9-1-1.jpg', covers: ['own-9-1-1.jpg'] }],
    photos: [], sessions: [], progress: [],
    covers: [{ file: 'own-9-1-1.jpg', data: Buffer.from('the picture').toString('base64') }],
    prefs: { currency: 'EUR', excluded: ['mdd'] },
    legends: { 77: { codes: ['310'], at: '2026-09-01T00:00:00.000Z' } },
    drills: { 310: { code: '310', name: 'Black', hex: '#000000' } }
  };
  const r = await m.api('/restore', { method: 'POST', body: JSON.stringify(file) });
  assert.equal(r.ownCovers, 1, 'the cover in the backup was not written');
  assert.equal(r.legends, 1, 'the colour lists in the backup were not restored');
  assert.equal(m.files.get('covers/own-9-1-1.jpg').toString(), 'the picture');
  const back = (await m.api('/projects')).find((x) => x.title === 'From the backup');
  assert.equal(back.cover, 'own-9-1-1.jpg', 'the restored project lost the cover you chose');
  assert.equal((await m.api('/prefs')).currency, 'EUR', 'your settings did not come back');
  assert.deepEqual((await m.api('/legends'))['77'].codes.map((c) => c.code), ['310']);
  assert.deepEqual((await m.api('/drills'))['310'], { code: '310', name: 'Black', hex: '#000000', finish: null },
                   'DAC\'s drill list did not come back');

  // a colour list already here is not replaced by an older one from a backup
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [{ variant: '77', owned: true,
      colors: { status: 'available', codes: ['310', '939'] } }] } }) });
  await m.api('/restore', { method: 'POST', body: JSON.stringify(file) });
  assert.equal((await m.api('/legends'))['77'].codes.length, 2,
               'an older colour list from a backup overwrote a newer one');
  await idbDirect.del('meta', 'legends');
});

test('a backup carries progress history, and restoring twice does not double it', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  const p = await m.seed({ title: 'Tracked', status: 'started', drills: 80000, progress: 0,
                           date_ordered: '2026-01-01', date_started: '2026-01-05' });
  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ progress: 25 }) });

  const full = await m.api('/projects/' + p.id);
  assert.equal(full.progress_history.length, 1, 'the project does not carry its history');
  const backup = JSON.stringify({
    version: 3, projects: [full], photos: [], sessions: [],
    progress: full.progress_history.map((h) => ({ ...h, project_id: p.id }))
  });

  // restore into an empty logbook
  await m.api('/projects/' + p.id, { method: 'DELETE' });
  const first = await m.api('/restore', { method: 'POST', body: backup });
  assert.equal(first.progress, 1, 'the history was not restored');

  const today = new Date().toISOString().slice(0, 10);
  const q = `?year=${today.slice(0, 4)}&month=${today.slice(5, 7)}`;
  assert.equal((await m.api('/summary' + q)).totals.placed, 20000);

  // and again: the same diamonds must not be counted twice
  const second = await m.api('/restore', { method: 'POST', body: backup });
  assert.equal(second.progress, 0, 'restoring twice duplicated the history');
  assert.equal((await m.api('/summary' + q)).totals.placed, 20000);
});

/* The rule that a status implies its earlier dates ran when a status was
   changed and not when a project was created, so anything added from the
   catalogue kept the default status and arrived with no dates at all — and then
   belonged to no month, which is why a year did not add up to All time. */
test('a project created with a status gets the dates that status implies', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });

  const waiting = await m.seed({ title: 'Added from the catalogue', status: 'notReceived' });
  assert.ok(waiting.date_ordered, 'a kit on its way has no order date');

  const here = await m.seed({ title: 'On the shelf', status: 'received' });
  assert.ok(here.date_ordered && here.date_received);

  // a wish-list kit has not been bought, so it gets no dates at all
  const wished = await m.seed({ title: 'Wished for', status: 'wishlist' });
  assert.ok(!wished.date_ordered && !wished.date_received);

  // and a date you supplied is yours
  const mine = await m.seed({ title: 'Ordered in February', status: 'received', date_ordered: '2026-02-01' });
  assert.equal(mine.date_ordered, '2026-02-01');

  // so nothing new lands outside every year
  assert.equal((await m.api('/summary?year=2026')).totals.undated, 0);
});

/* A logbook built over months has gaps in it, and the only way to find them was
   to open everything. A project with no order date is the one that matters:
   it belongs to no month and falls quietly out of every year. */
test('the logbook can show you what still needs filling in', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  const complete = await m.seed({ title: 'All there', status: 'received', price: 50,
                                  drills: 40000, width_in: 20, height_in: 20, date_ordered: '2026-02-01' });
  const bare = await m.seed({ title: 'Nothing known', status: 'received' });
  // older builds left projects with no dates at all
  await m.api('/projects/' + bare.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  await m.go('#/');
  await m.tap('[data-act="lbfilters"]');
  const chip = m.find('[data-act="lbgaps"][data-k="dates"]');
  assert.ok(chip, 'there is no way to find the projects with no dates');
  assert.match(chip.textContent, /No dates · 1/, chip.textContent);

  await m.tap('[data-act="lbgaps"][data-k="dates"]');
  const titles = m.all('.card .name').map((n) => n.textContent);
  assert.deepEqual(titles, ['Nothing known']);

  // tapping it again turns it off, like every other filter
  await m.tap('[data-act="lbgaps"][data-k="dates"]');
  assert.equal(m.all('.card .name').length, 2);

  // and a gap nobody has is not offered
  await m.api('/projects/' + bare.id, { method: 'DELETE' });
  await m.api('/projects/' + complete.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ price: 50 }) });
  await m.go('#/');
  await m.tap('[data-act="lbfilters"]');
  assert.equal(m.find('[data-act="lbgaps"][data-k="dates"]'), null,
               'a filter for a gap that nobody has is just noise');
});

test('the summary takes you straight to the projects with no dates', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  await m.seed({ title: 'Dated', status: 'received', price: 40, date_ordered: '2026-02-02' });
  const bare = await m.seed({ title: 'Undated', status: 'received', price: 60 });
  await m.api('/projects/' + bare.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  await m.go('#/summary');
  await m.tap('[data-act="sumyear"][data-k="2026"]');
  await m.tap('[data-act="shownodates"]');

  assert.equal(globalThis.location.hash, '#/', 'it should land on the logbook');
  assert.deepEqual(m.all('.card .name').map((n) => n.textContent), ['Undated'],
                   'the logbook is not showing the undated projects');
});

/* The date rule ran when a status was tapped, and a new project already has one
   selected — so add from the catalogue and save, which is the commonest path
   there is, went through the form with every date box empty. */
test('a new project shows the dates its status implies before you save', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  await m.sync();
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');

  const ordered = m.find('#date_ordered');
  assert.ok(ordered, 'the form has no order date field');
  assert.match(ordered.getAttribute('value'), /^\d{4}-\d{2}-\d{2}$/,
               'the form shows no order date for a kit that is on its way');

  // what it shows is what it saves
  await m.tap('[data-act="save"]');
  const [saved] = await m.api('/projects');
  assert.equal(saved.date_ordered, ordered.getAttribute('value'));

  // a wish-list kit has not been bought, so the form offers no dates for it
  await m.go('#/new');
  await m.tap('#status .opt[data-k="wishlist"]');
  assert.equal(m.find('#date_ordered').value || '', '',
               'a kit you have only wished for was given an order date');
});

test('a date row is not a label, so the picker is not closed by its own tap', () => {
  // A label forwards a second, synthetic click to the control it names. With the
  // input covering the whole row that meant one tap opened the picker and shut
  // it again, which is what "it pops up and immediately disappears" was.
  const src = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
  assert.ok(!/<label[^>]*class="row daterow"/.test(src),
            'the date row is a label again, which closes the picker as it opens');
  assert.match(src, /<div class="row daterow">/);
});

test('the undated projects can be dated from the day they were added', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });

  const bare = await m.seed({ title: 'No dates', status: 'received', price: 40 });
  await m.api('/projects/' + bare.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });
  await m.seed({ title: 'Wished', status: 'wishlist' });
  await m.seed({ title: 'Already dated', status: 'received', date_ordered: '2026-02-01' });

  assert.equal((await m.api('/projects/backfill-dates')).candidates, 1);
  assert.equal((await m.api('/projects/backfill-dates', { method: 'POST' })).filled, 1);

  const byTitle = Object.fromEntries((await m.api('/projects')).map((r) => [r.title, r]));
  assert.ok(byTitle['No dates'].date_ordered, 'the undated project was not dated');
  assert.equal(byTitle['No dates'].date_ordered,
               String(byTitle['No dates'].created_at).slice(0, 10));
  // a wish-list kit has not been bought, and a date you typed is yours
  assert.ok(!byTitle['Wished'].date_ordered);
  assert.equal(byTitle['Already dated'].date_ordered, '2026-02-01');

  // running it twice does nothing the second time
  assert.equal((await m.api('/projects/backfill-dates', { method: 'POST' })).filled, 0);
});

test('the summary offers the backfill, and asks first', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  const bare = await m.seed({ title: 'Undated', status: 'received', price: 40 });
  await m.api('/projects/' + bare.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  /* Offered on All time too. With nothing dated there are no year chips at all,
     so an offer that only appeared under a year would be unreachable by exactly
     the logbook that needs it most. */
  await m.go('#/summary');
  assert.ok(m.find('[data-act="backfilldates"]'), 'the summary does not offer to fill them in');

  // saying no changes nothing
  m.answerConfirms(false);
  await m.tap('[data-act="backfilldates"]');
  assert.ok(!(await m.api('/projects/' + bare.id)).date_ordered, 'it dated them without asking');

  m.answerConfirms(true);
  await m.tap('[data-act="backfilldates"]');
  assert.ok((await m.api('/projects/' + bare.id)).date_ordered);
});

/* The tap that opens a date picker must do nothing else. The input carries a
   data-act so a pick can be routed, and the click delegation matched the same
   attribute — so opening the calendar also ran the save, which re-rendered the
   page and took the input, and the picker with it, out from under the finger.
   The earlier test only ever dispatched `change`, so it never saw this. */
test('the tap that opens a date picker does not itself save anything', async () => {
  const m = await mount();
  const p = await m.seed({ title: 'Moon Eater', status: 'received',
                           date_ordered: '2026-03-01', date_received: '2026-03-08' });
  await m.go('#/p/' + p.id);

  const el = m.find('[data-act="setdate"][data-k="date_started"]');
  const before = m.find('.daterow');
  el.dispatchEvent({ type: 'click' });
  await m.settle();

  // nothing saved, nothing navigated, and the row was not rebuilt underneath it
  assert.equal((await m.api('/projects/' + p.id)).date_started ?? null, null,
               'opening the picker saved a date on its own');
  assert.equal(globalThis.location.hash, '#/p/' + p.id);
  assert.equal(m.find('.daterow'), before, 'the page re-rendered and took the picker with it');

  // and the pick itself still works
  el.value = '2026-08-20';
  el.dispatchEvent({ type: 'change' });
  await m.settle();
  const row = await m.api('/projects/' + p.id);
  assert.equal(row.date_started, '2026-08-20');
  assert.equal(row.status, 'started', 'the status did not follow the date');
});

/* A canvas size implies roughly how many diamonds cover it, and that estimate
   was only ever applied by the order importer — so a kit added from the
   catalogue or by hand, from a shop that publishes no count, had nothing. */
test('a canvas with a size gets an estimated diamond count however it arrived', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });

  const byHand = await m.seed({ title: 'By hand', status: 'received',
                                width_in: 24, height_in: 32, shape: 'Square' });
  assert.ok(byHand.drills > 0, 'a canvas with a size got no estimate');
  assert.equal(byHand.drills_estimated, 1, 'the estimate is not marked as one');

  // no shape, no estimate: the density depends on it
  const noShape = await m.seed({ title: 'No shape', status: 'received', width_in: 24, height_in: 32 });
  assert.ok(!noShape.drills, 'guessed a count with no drill shape to go on');

  // and a real count is never replaced by a guess
  const counted = await m.seed({ title: 'Counted', status: 'received', width_in: 24, height_in: 32,
                                 shape: 'Square', drills: 12345 });
  assert.equal(counted.drills, 12345);
  assert.ok(!counted.drills_estimated);
});

test('relinking fills the blanks from the listing and leaves the rest alone', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  await m.sync();

  // a project with almost nothing on it, and one thing typed by hand
  const p = await m.seed({ title: 'Blank', status: 'received', colors: 7 });
  const linked = await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dac_handle: 'moon-eater', shop: 'dac' }) });

  assert.equal(linked.artist, 'Yuumei Art', 'relinking brought across no artist');
  assert.ok(linked.width_in > 0 && linked.height_in > 0, 'no canvas size came across');
  assert.ok(linked.drills > 0, 'no diamond count came across');
  assert.equal(linked.shape, 'Square');
  assert.ok(linked.price > 0, 'no price came across');
  assert.equal(linked.price_source, 'catalogue', 'a price from the shop should say where it came from');
  // the colour count was typed, so it stays as it was
  assert.equal(linked.colors, 7, 'relinking overwrote a value that was typed by hand');

  // relinking again changes nothing that is now filled in
  const again = await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dac_handle: 'moon-eater-2', shop: 'dac' }) });
  assert.equal(again.colors, 7);
  assert.equal(again.artist, 'Yuumei Art');
});

test('a kit picked from the catalogue arrives with its details filled in', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  await m.sync();
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');
  await m.tap('[data-act="save"]');

  const [saved] = await m.api('/projects');
  assert.equal(saved.artist, 'Yuumei Art');
  assert.ok(saved.drills > 0, 'the diamond count did not come across');
  assert.ok(saved.colors > 0);
  assert.ok(saved.date_ordered, 'and it should still get the date its status implies');
});

test('an estimated count never blocks the real one', async () => {
  const kit = muniProduct();
  const m = await muniMount(kit);
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });

  /* A size with no count gets an estimate. An estimate is a number, so it would
     have looked like a filled field and stopped the shop's real count ever
     being fetched — a guess outliving the truth. */
  const p = await m.seed({ title: 'Guessed', status: 'started', width_in: 20, height_in: 24, shape: 'Square' });
  assert.ok(p.drills > 0 && p.drills_estimated, 'no estimate was made');
  const guess = p.drills;

  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shop: 'muni', dac_handle: kit.handle }) });
  const after = await m.api('/projects/' + p.id);

  assert.equal(after.drills, 95200, `the estimate of ${guess} was never replaced`);
  assert.ok(!after.drills_estimated, 'it is a counted number now, not an estimate');
});

/* An order history knows when you bought things. The import only ever created
   what was missing and skipped the rest as duplicates, so a second import could
   not answer the one question a logbook cannot answer for itself. */
const ORDER_CSV = 'Order,Date,Payment Status,Fulfillment Status,Total,Products\n' +
                  '#100,2026/03/07,paid,fulfilled,£169.00,Moon Eater\n';

test('an order history fills the blanks on projects already in the logbook', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  await m.sync();

  // the project is already there, with no order date and a colour count typed in
  const p = await m.seed({ title: 'Moon Eater', status: 'received', colors: 7 });
  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  const preview = await m.api('/import/preview?shop=dac', { method: 'POST', body: ORDER_CSV });
  const dupe = preview.kits.find((k) => k.duplicate);
  assert.ok(dupe, 'the order line did not match the project already in the logbook');
  assert.equal(preview.summary.fillable, 1);
  assert.ok(dupe.fills.date_ordered, 'the order date is not offered as a fill');
  assert.ok(!('colors' in dupe.fills), 'a colour count typed by hand was offered up to be overwritten');

  const r = await m.api('/import/fill', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kits: [dupe] }) });
  assert.equal(r.filled, 1);

  const after = await m.api('/projects/' + p.id);
  assert.equal(after.date_ordered, '2026-03-07', 'the order date was not filled in');
  assert.equal(after.colors, 7, 'the typed colour count was overwritten');
  assert.equal(after.order_ref, '#100');

  // and it no longer counts as undated
  assert.equal((await m.api('/summary')).totals.undated, 0);

  // running it again fills nothing, because nothing is blank any more
  const again = await m.api('/import/fill', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kits: [dupe] }) });
  assert.equal(again.filled, 0);
});

test('the review screen offers the fill, on the tab where the matches are', () => {
  /* The review is reached through a file input, which a test cannot hand a file
     to; the behaviour above is covered at the API. This checks the offer is
     actually wired to it and sits on the Logged tab, where the projects it
     talks about are listed. */
  const src = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
  assert.match(src, /tab === 'dupe' && sum\.fillable/, 'the fill is not offered on the Logged tab');
  assert.match(src, /data-act="importfill"/);
  assert.match(src, /act === 'importfill'/, 'the button has no handler');
  assert.match(src, /'\/import\/fill'/, 'the handler does not call the fill route');
});

test('an order for a kit the shop no longer sells can still date it', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  await m.sync();

  /* Shops retire listings. A kit bought last May may not be sold any more, and
     those are exactly the oldest — and so the undated — projects. The line will
     not match the catalogue, but the logbook still has the project. */
  const p = await m.seed({ title: 'Retired Canvas', status: 'received' });
  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  const csv = 'Order,Date,Payment Status,Fulfillment Status,Total,Products\n' +
              '#900,2026/05/24,paid,fulfilled,£70.00,Retired Canvas\n';
  const preview = await m.api('/import/preview?shop=dac', { method: 'POST', body: csv });

  assert.equal(preview.kits.length, 0, 'the catalogue should not have matched it');
  const line = (preview.skipped || []).find((x) => x.fillCount > 0);
  assert.ok(line, 'a line the catalogue could not match was not offered against the logbook');
  assert.equal(preview.summary.fillable, 1);

  await m.api('/import/fill', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kits: [line] }) });
  assert.equal((await m.api('/projects/' + p.id)).date_ordered, '2026-05-24');

  // and a line matching nothing in the logbook is still just skipped
  const other = 'Order,Date,Payment Status,Fulfillment Status,Total,Products\n' +
                '#901,2026/05/24,paid,fulfilled,£70.00,Never Heard Of It\n';
  const second = await m.api('/import/preview?shop=dac', { method: 'POST', body: other });
  assert.equal(second.summary.fillable, 0);
});

/* A bulk change to your records belongs where you would look for one. It was
   small grey underlined text part-way down the summary, which is not a place
   anybody finds an action. */
test('the offer to date undated projects is in Settings, under Your data', async () => {
  const m = await mount();
  for (const q of await m.api('/projects')) await m.api('/projects/' + q.id, { method: 'DELETE' });
  const p = await m.seed({ title: 'Undated', status: 'received' });
  await m.api('/projects/' + p.id, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date_ordered: null, date_received: null }) });

  await m.go('#/settings');
  assert.ok(m.find('[data-act="backfilldates"]'), 'Settings does not offer to fill in the dates');
  assert.ok(m.find('[data-act="shownodates"]'), 'Settings does not offer to show them');
  // it says how many, so you know what you are agreeing to
  assert.match(m.screen(), /1 project has no order date/);

  // and once there is nothing to do, the offer is not there
  await m.api('/projects/backfill-dates', { method: 'POST' });
  await m.go('#/settings');
  assert.equal(m.find('[data-act="backfilldates"]'), null,
               'the offer outlived the thing it was offering to fix');
});

/* An order history only makes sense against the shop it came from — the titles
   are matched to that shop's catalogue. The import silently assumed Diamond Art
   Club, so a history from anywhere else was matched against the wrong catalogue
   and found nothing, with no way to say otherwise. */
test('the import says which shop it is reading the file against', async () => {
  const m = await mount({ products: [muniProduct()], shop: 'muni' });
  await m.api('/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ excluded: [] }) });
  await m.sync();
  await m.go('#/import');

  const chip = m.find('[data-act="importshop"][data-k="muni"]');
  assert.ok(chip, 'the import does not say which shop it is about to read this as');
  assert.equal(chip.getAttribute('aria-pressed'), 'true');
  assert.match(m.find('#drop').textContent, /Munimade/,
               'the dropzone does not name the shop the file will be matched against');

  // and the chosen shop is what the preview is asked for, rather than always dac
  const src = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
  assert.match(src, /\/import\/preview\?shop=' \+ encodeURIComponent\(S\.importShop\)/,
               'the import still asks for a fixed shop');
});

/* A CSV you did not mean to open used to be a one-way door. The review screen's
   back arrow left the import altogether, and the half-read file stayed in hand,
   so coming back to Import showed the same review again — with no way to reach
   the file picker short of finishing an import you did not want. */
test('backing out of a review returns to the file picker, not out of the import', async () => {
  const m = await mount();
  await m.sync();
  await m.go('#/import');
  await m.dropCsv(ORDER_CSV);

  assert.ok(m.find('[data-act="itab"]'), 'choosing a file did not reach the review');

  await m.tap('.titlerow [aria-label="Back"]');
  assert.ok(m.find('#csv'), 'backing out of the review did not return to the file picker');
  assert.equal(m.find('[data-act="itab"]'), null, 'the abandoned review is still on screen');

  // and the file really was let go of, so a second look starts clean
  await m.go('#/');
  await m.go('#/import');
  assert.ok(m.find('#csv'), 'the abandoned file came back');
});

/* Diamond Art Club's order history now comes as a spreadsheet. It merges like
   the CSV did — new kits are offered, kits already logged are matched — but
   its prices are exact, and fulfilled still only means sent. */
test('DAC’s spreadsheet export imports, and merges with kits already logged', async () => {
  const m = await mount({ products: [
    { ...DAC_KIT(1, 101, 'Moon Eater') },
    { ...DAC_KIT(2, 202, 'Wild Bloom') },
    { id: 3, title: 'Stainless Steel 12 Tip Multiplacer', vendor: 'DAC', handle: 'multiplacer',
      product_type: 'Accessories', images: [{ src: 'https://cdn.shopify.com/kit.jpg' }],
      variants: [{ id: 303, sku: 'ACC-1', title: 'Default Title', price: '18.00', available: true }] }] });
  await m.sync();
  await emptyLogbook(m);
  // already logged, with a price from a guess
  const logged = await m.seed({ title: 'Wild Bloom', status: 'started', shop: 'dac', dac_handle: 'wild-bloom',
                                price: 60, price_source: 'catalogue' });

  const file = dacExport([
    { ref: '#100001', serial: 46289.64, delivery: 'Fulfilled', items: [
      { name: 'Moon Eater - 22" x 28" (56cm x 71cm) / Square with 40 Colors / 60,000', original: 47, discount: 7.05 },
      { name: 'Stainless Steel 12 Tip Multiplacer', original: 18, discount: 2.7 }] },
    { ref: '#100002', serial: 46200.2, delivery: 'Unfulfilled', items: [
      { name: 'Wild Bloom - 22" x 28" (56cm x 71cm) / Square with 40 Colors / 60,000', original: 94, discount: 14.1 }] }]);
  await m.go('#/import');
  assert.match(m.find('#csv').getAttribute('accept'), /\.xlsx/, 'the picker does not offer spreadsheets');
  await m.dropCsv(file, 'Diamond-Art-Club-Orders-2026-09-24.xlsx');
  assert.ok(m.find('[data-act="itab"]'), 'choosing the spreadsheet did not reach the review');

  const P = await m.api('/import/preview?shop=dac', { method: 'POST', body: new Uint8Array(file).buffer });
  assert.deepEqual(P.warnings, []);
  const moon = P.kits.find((k) => k.title === 'Moon Eater');
  assert.equal(moon.duplicate, false);
  assert.deepEqual([moon.price, moon.priceSource, moon.orderDate], [39.95, 'order', '2026-09-24']);
  assert.equal(moon.status, 'notReceived', 'a fulfilled order arrived as received');
  assert.equal(P.skipped.length, 1, 'the multiplacer was not left out');

  const wild = P.kits.find((k) => k.title === 'Wild Bloom');
  assert.equal(wild.duplicate, true, 'a kit already logged was offered as new');
  assert.equal(wild.duplicateId, logged.id);
  assert.deepEqual(wild.priceUpdate, { from: 60, to: 79.9, yours: false }, 'the exact price was not offered as a correction');
  // a blank the order can fill is offered; a date the logbook already has is not
  assert.equal(wild.fills.order_ref, '#100002', 'the order number was not offered to fill the blank');
  assert.equal(wild.fills.date_ordered, undefined, 'a date you already have was offered for replacing');

  // the merge: fill the blanks and correct the price, and nothing else moves
  const before = await m.api('/projects/' + logged.id);
  await m.api('/import/fill', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kits: [wild] }) });
  await m.api('/import/prices', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kits: [wild] }) });
  const after = await m.api('/projects/' + logged.id);
  assert.equal(after.status, 'started', 'the import changed a status you set');
  assert.deepEqual([after.price, after.price_source, after.order_ref], [79.9, 'order', '#100002']);
  assert.equal(after.date_ordered, before.date_ordered, 'the merge replaced a date you already had');
});

test('a spreadsheet that is not an order export is turned away politely', async () => {
  const m = await mount();
  await m.sync();
  const { makeXlsx } = await import('./xlsxfixture.mjs');
  await assert.rejects(
    m.api('/import/preview?shop=dac', { method: 'POST', body: new Uint8Array(makeXlsx({ Budget: [['Month']] })).buffer }),
    /not an order export/);
  await assert.rejects(
    m.api('/import/preview?shop=dac', { method: 'POST', body: new TextEncoder().encode('%PDF-1.4').buffer }),
    /neither a CSV nor a spreadsheet/);
});

test('leaving the import by any other route lets go of a half-read file', async () => {
  const m = await mount();
  await m.sync();
  await m.go('#/import');
  await m.dropCsv(ORDER_CSV);
  assert.ok(m.find('[data-act="itab"]'), 'choosing a file did not reach the review');

  await m.go('#/settings');            // the phone's own Back, a tapped link — same thing
  await m.go('#/import');
  assert.ok(m.find('#csv'), 'the import reopened onto a review of a file already abandoned');
});

/* A cover is the picture of the canvas you are about to spend eighty hours on.
   It was fetched at 600px wide — fine for a thumbnail, soft the moment you open
   it. Shopify serves whatever width you ask for, so asking for a small one was
   the only thing making these pictures compressed. */
test('a cover is fetched at full fidelity, not a thumbnail', async () => {
  const m = await mount();
  await m.sync();
  const cat = await m.api('/catalogue/search?q=moon');
  m.net.length = 0;
  await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });

  const shots = m.net.filter((u) => /\.(jpg|jpeg|png|webp)/i.test(u));
  assert.ok(shots.length, 'adding a kit fetched no pictures at all');
  for (const u of shots)
    assert.equal(new URL(u).searchParams.get('width'), null,
                 'a cover was fetched at a asked-for width, so it is not the original');
});

/* The pictures already on disk were fetched small, and the filename does not
   say how wide they are — so the "is it already here?" check kept handing back
   the soft copy for ever. Existing kits have to be able to catch up. */
test('kits cached before full fidelity can be upgraded in place', async () => {
  const m = await mount();
  await m.sync();
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });

  // put it back the way an older version of the app left it
  const row = await m.api('/projects/' + made.id);
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  const before = await m.api('/projects/upgrade-covers');
  assert.equal(before.candidates, 1, 'the kit with soft pictures was not offered an upgrade');

  m.net.length = 0;
  const done = await m.api('/projects/upgrade-covers', { method: 'POST' });
  assert.equal(done.upgraded, 1, 'the upgrade skipped the kit whose file was already on disk');
  const shots = m.net.filter((u) => /\.(jpg|jpeg|png|webp)/i.test(u));
  assert.ok(shots.length, 'the upgrade re-fetched nothing — the on-disk check still short-circuits');
  for (const u of shots)
    assert.equal(new URL(u).searchParams.get('width'), null, 'refetched at a reduced width');

  // and it does not keep offering to do work it has already done
  assert.equal((await m.api('/projects/upgrade-covers')).candidates, 0,
               'the upgrade offers itself again after finishing');
  assert.ok(row.cover, 'sanity: the project had a cover to begin with');
});

/* Moving a kit to Started is the moment you actually look at it. */
test('changing status fetches full fidelity for a kit still on thumbnails', async () => {
  const m = await mount();
  await m.sync();
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  m.net.length = 0;
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'started' }) });
  const shots = m.net.filter((u) => /\.(jpg|jpeg|png|webp)/i.test(u));
  assert.ok(shots.length, 'a status change did not hot-fetch the full-fidelity pictures');
});

/* An offer nobody can find is not an offer. */
test('the offer to get full-size pictures is in Settings, under Your data', async () => {
  const m = await mount();
  await m.sync();
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  await m.go('#/settings');
  assert.ok(m.find('[data-act="upgradecovers"]'), 'Settings never offers to fetch the full-size pictures');

  await m.tap('[data-act="upgradecovers"]');
  // the button starts a job now, so wait for it the way the screen does
  for (let i = 0; i < 400; i++) {
    if (!(await m.api('/projects/upgrade-covers')).candidates) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal((await m.api('/projects/upgrade-covers')).candidates, 0, 'the button did not do it');

  await m.go('#/settings');
  assert.equal(m.find('[data-act="upgradecovers"]'), null,
               'the offer outlived the thing it was offering to fix');
});

/* Picking a kit you already own used to open a blank New project form, so the
   only way to notice was to recognise your own canvas halfway through typing it
   in again — and the logbook would then hold it twice, splitting its hours,
   photos and progress between two rows. */
test('picking a kit already in the logbook opens it instead of adding it twice', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  const before = (await m.api('/projects')).length;

  m.answerConfirms(true);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');

  assert.equal(globalThis.location.hash, '#/p/' + made.id, 'it did not open the kit already logged');
  assert.equal((await m.api('/projects')).length, before, 'a second copy was created anyway');
});

/* Owning two of the same canvas is a real thing, so the answer is an offer, not
   a refusal. */
test('declining opens the New project form so a second copy can still be added', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });

  m.answerConfirms(false);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');
  assert.equal(globalThis.location.hash, '#/new', 'saying no did not let a second copy be added');
});

/* A kit typed in by hand has no listing behind it, and is still the same canvas. */
test('a kit added by hand is recognised by name, with no listing link', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const typed = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title.toUpperCase() }) });   // no shop, no handle

  m.answerConfirms(true);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');
  assert.equal(globalThis.location.hash, '#/p/' + typed.id, 'the one typed in by hand went unrecognised');
});

/* Kits saved before covers went full width cannot be caught up by saving them —
   re-picking the same listing is not a relink, and refetching a picture that has
   not changed is waste. So the catching up happens once, by itself, on the first
   launch after updating. */
test('kits still on thumbnails are caught up on launch, without being asked', async () => {
  const first = await mount();
  await first.sync();
  await emptyLogbook(first);
  const cat = await first.api('/catalogue/search?q=moon');
  const made = await first.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  // put it back the way a version before full-fidelity covers left it
  await first.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });
  assert.equal((await first.api('/projects/upgrade-covers')).candidates, 1);

  // the next launch
  const next = await mount();
  await next.settle();
  await next.settle();

  assert.equal((await next.api('/projects/upgrade-covers')).candidates, 0,
               'launching did not catch up the kits still on thumbnails');
  const shots = next.net.filter((u) => /\.(jpg|jpeg|png|webp)/i.test(u));
  assert.ok(shots.length, 'launching fetched no pictures at all');
  for (const u of shots)
    assert.equal(new URL(u).searchParams.get('width'), null, 'launch refetched at a reduced width');
});

/* Covers were fetched at 1600 before they were fetched at full size, and those
   kits were marked done. A mark that only says "done" cannot tell the two
   apart, so they would have kept the smaller picture for ever. */
for (const fidelity of [1, 2]) test(`kits at old picture fidelity ${fidelity} are caught up again on launch`, async () => {
  const first = await mount();
  await first.sync();
  await emptyLogbook(first);
  const cat = await first.api('/catalogue/search?q=moon');
  const made = await first.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  // Both the 1600px pass and the old original pass need fresh cache URLs.
  await first.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: fidelity }) });

  assert.equal((await first.api('/projects/upgrade-covers')).candidates, 1,
               'a kit at an old fidelity was treated as already done');

  const next = await mount();
  await next.settle(); await next.settle();
  assert.equal((await next.api('/projects/upgrade-covers')).candidates, 0, 'launch did not catch it up');
});

/* The Settings panel said only how many were left, in a box it rewrote itself,
   with nothing on screen once the page was painted again — so there was no way
   to tell what had been done, what was left, or whether anything was happening. */
test('the picture upgrade reports what is done, not only what is left', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  const before = await m.api('/projects/upgrade-covers');
  assert.equal(before.total, 1, 'it does not say how many kits it is counting');
  assert.equal(before.done, 0);
  assert.equal(before.candidates, 1);
  assert.deepEqual(before.pending.map((p) => p.id), [made.id], 'it cannot name what is left');

  await m.api('/projects/upgrade-covers', { method: 'POST' });
  const after = await m.api('/projects/upgrade-covers');
  assert.equal(after.done, 1, 'a finished kit is not counted as done');
  assert.deepEqual(after.pending, []);
});

/* A count worked out from a box on one screen dies with that screen. Worked out
   from the projects themselves it is right on any screen, at any time. */
test('what is done survives a reload, because it is read off the projects', async () => {
  const first = await mount();
  await first.sync();
  await emptyLogbook(first);
  const cat = await first.api('/catalogue/search?q=moon');
  for (const t of [cat[0], cat[1]].filter(Boolean))
    await first.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: t.title, shop: t.shop, dac_handle: t.handle }) });
  const all = await first.api('/projects');
  await first.api('/projects/' + all[0].id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  const seen = await first.api('/projects/upgrade-covers');
  const next = await mount();                       // a reload
  const again = await next.api('/projects/upgrade-covers');
  assert.equal(again.total, seen.total, 'the total reset on reload');
  assert.ok(again.total > 0, 'sanity: there are kits to count');
});

/* Progress you cannot see is indistinguishable from nothing happening. */
test('the picture upgrade runs as a job, so its progress can be watched', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  const { job } = await m.api('/projects/upgrade-covers?job=1', { method: 'POST' });
  assert.ok(job, 'the upgrade does not report itself as a job');
  let j;
  for (let i = 0; i < 400; i++) {
    j = await m.api('/jobs/' + job);
    if (j.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(j.state, 'done', 'the job never finished: ' + (j.error || ''));
  assert.equal(j.total, 1, 'the job never said how much there was to do');
  assert.equal(j.done, 1);
});

/* And the logbook can show you which ones they are. */
test('the logbook can filter to kits without full-size pictures', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  await m.go('#/');
  await m.tap('[data-act="lbfilters"]');
  assert.ok(m.find('[data-act="lbgaps"][data-k="pics"]'),
            'the logbook cannot show which kits are still on small pictures');
});

/* Two bars for one thing, and a count painted once that then sat still while
   the fetch ran — "1 of 128" however many had actually been done. */
test('the picture panel has one progress line, and a count that is live', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  await m.go('#/settings');
  const panel = m.find('[data-act="upgradecovers"]').closest('.panel');
  assert.equal(panel.querySelectorAll('.progressline').length, 1,
               'the picture panel draws more than one progress line');
  assert.ok(panel.querySelector('#hificount'), 'the count cannot be updated in place');
  assert.ok(panel.querySelector('#hifibar'), 'the bar cannot be moved in place');
  assert.match(panel.querySelector('#hificount').textContent, /0 of 1 kit/);

  await m.tap('[data-act="upgradecovers"]');
  /* The second line used to appear only once the fetch was under way, inside the
     box the job drew for itself. Scoped to this panel: the diamonds-placed bar
     further up the screen is a different thing and has every right to be there. */
  const live = m.find('#hificount').closest('.panel');
  assert.equal(live.querySelectorAll('.progressline').length, 1,
               'a second progress line appears while the fetch is running');

  for (let i = 0; i < 400; i++) {
    if (!(await m.api('/projects/upgrade-covers')).candidates) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  await m.settle();
  await m.go('#/settings');
  assert.match(m.text(), /1 of 1 kit/, 'the count never caught up with what was done');
});

/* Fetching a hundred kits takes a while, and the only sign it was happening
   lived on the Settings screen — so walking away looked exactly like it having
   stopped, and the only way to be sure was to sit there and watch it. */
test('the picture fetch keeps going, and says so, after you navigate away', async () => {
  const m = await mount({ slowImages: 60 });   // long enough to be caught in the act
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover_hifi: 0 }) });

  await m.go('#/settings');
  await m.tap('[data-act="upgradecovers"]');
  await m.go('#/');                       // walk away

  assert.ok(m.find('#coverpill'), 'nothing anywhere says the fetch is still going');

  for (let i = 0; i < 400; i++) {
    if (!(await m.api('/projects/upgrade-covers')).candidates) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal((await m.api('/projects/upgrade-covers')).candidates, 0,
               'walking away stopped the fetch');
  // the watcher notices it has finished on its next tick, then clears the pill
  for (let i = 0; i < 60; i++) {
    if (!m.find('#coverpill')) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(m.find('#coverpill'), null, 'the sign outlived the fetch it was about');
});

/* The count above the results was left behind when a search found nothing: the
   empty state returned before the label was touched, so "3 kits" sat above
   "Nothing found" and looked like results the screen was refusing to show. */
test('a search that finds nothing clears the count above it', async () => {
  const m = await mount();
  await m.sync();
  await m.go('#/browse');

  const q = m.find('#bq');
  q.value = 'moon';
  await q.oninput();
  await new Promise((r) => setTimeout(r, 320));
  await m.settle();
  assert.match(m.find('#browsecount').textContent, /kit/, 'a search with hits shows no count');

  q.value = 'zzzzzzzz';
  await q.oninput();
  await new Promise((r) => setTimeout(r, 320));
  await m.settle();
  assert.ok(m.text().includes('Nothing found'), 'sanity: the search should have found nothing');
  assert.equal(m.find('#browsecount').textContent, '',
               'the count from the previous search is still sitting above "Nothing found"');
});

/* A price already set is not blank, so the blanks-only fill never corrects one.
   When an order history says a different figure — a discount applied after the
   kit was logged — that difference has to be offered separately, and offered
   without putting anything you typed yourself at risk. */
test('an order history offers to correct prices it disagrees with', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle,
                           price: 999, price_source: 'order' }) });

  const csv = 'Order,Date,Payment Status,Fulfillment Status,Total,Products\n'
            + `#900,2026/03/07,paid,delivered,£12.34,${cat[0].title}\n`;
  const pre = await m.api('/import/preview?shop=dac', { method: 'POST', body: csv });
  const dupe = pre.kits.find((k) => k.duplicate);
  assert.ok(dupe, 'the kit already logged was not recognised as a duplicate');
  assert.ok(dupe.priceUpdate, 'the preview does not notice the order disagrees on price');
  assert.equal(dupe.priceUpdate.from, 999);
  assert.equal(dupe.priceUpdate.to, 12.34);
  assert.equal(dupe.priceUpdate.yours, false);
  assert.equal(pre.summary.priceChanges, 1, 'the summary does not count what it could correct');

  const r = await m.api('/import/prices', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kits: pre.kits.filter((k) => k.priceUpdate) }) });
  assert.equal(r.updated, 1);
  const after = await m.api('/projects/' + made.id);
  assert.equal(after.price, 12.34, 'the price was not corrected');
  assert.equal(after.price_source, 'order');
});

/* A figure you typed is the one thing an import must never quietly replace. */
test('a price you typed yourself is left alone, and said to be left alone', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  const made = await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle }) });
  await m.api('/projects/' + made.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ price: 42 }) });      // typed, so price_source becomes "you"

  const csv = 'Order,Date,Payment Status,Fulfillment Status,Total,Products\n'
            + `#901,2026/03/07,paid,delivered,£12.34,${cat[0].title}\n`;
  const pre = await m.api('/import/preview?shop=dac', { method: 'POST', body: csv });
  const dupe = pre.kits.find((k) => k.duplicate);
  assert.equal(dupe.priceUpdate.yours, true, 'it cannot tell a figure you typed from one it set');
  assert.equal(pre.summary.priceYours, 1, 'the summary does not say what it is leaving alone');

  await m.api('/import/prices', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kits: pre.kits.filter((k) => k.priceUpdate) }) });
  assert.equal((await m.api('/projects/' + made.id)).price, 42, 'it overwrote a price you typed');
});

/* The offer has to be reachable, and separate from the blanks-only fill. */
test('the price correction is offered on the duplicates tab, as its own button', async () => {
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const cat = await m.api('/catalogue/search?q=moon');
  await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: cat[0].title, shop: cat[0].shop, dac_handle: cat[0].handle,
                           price: 999, price_source: 'order' }) });

  await m.go('#/import');
  await m.dropCsv('Order,Date,Payment Status,Fulfillment Status,Total,Products\n'
                + `#902,2026/03/07,paid,delivered,£12.34,${cat[0].title}\n`);
  await m.tap('[data-act="itab"][data-k="dupe"]');

  assert.ok(m.find('[data-act="importprices"]'), 'the duplicates tab never offers to fix the price');
  await m.tap('[data-act="importprices"]');
  const all = await m.api('/projects');
  assert.equal(all[0].price, 12.34, 'tapping it did not correct the price');
});

/* DAC's logbook links an entry to its kit by product and variant ID, and that
   link is what carries the kit's drill legend. The catalogue threw both away. */
test('a catalogue row keeps the shop\'s own product and variant IDs', async () => {
  const m = await mount({ products: [{
    id: 7001, title: 'Moon Eater', vendor: 'Yuumei Art', handle: 'moon-eater',
    product_type: 'Diamond Art Kit', images: [{ src: 'https://cdn.shopify.com/kit.jpg' }],
    variants: [{ id: 99001, sku: 'DAC-7001S', title: '23.6" x 30.7" (59.9cm x 78cm) / Square with 42 Colors / 75433',
                 price: '169.00', available: true }] }] });
  await m.sync();
  const [row] = await m.api('/catalogue/search?q=moon');
  assert.equal(row.product_id, '7001', 'the product ID was not kept');
  assert.equal(row.variant_id, '99001', 'the variant ID was not kept');
  assert.equal(row.sku, 'DAC-7001S', 'the SKU DAC keys "Already purchased" by was not kept');
});

/* ------------------------------------------------ drill legends from DAC */
const DAC_KIT = (id, variant, title) => ({
  id, title, vendor: 'Artist', handle: title.toLowerCase().replace(/\W+/g, '-'),
  product_type: 'Diamond Art Kit', images: [{ src: 'https://cdn.shopify.com/kit.jpg' }],
  variants: [{ id: variant, sku: 'DAC-' + variant + 'S', title: '22" x 28" (56cm x 71cm) / Square with 40 Colors / 60000',
               price: '60.00', available: true }] });

async function legendMount() {
  const m = await mount({ products: [DAC_KIT(1, 101, 'Moon Eater'), DAC_KIT(2, 202, 'Wild Bloom')] });
  await m.sync();
  await emptyLogbook(m);
  const add = async (title, handle, status, extra = {}) =>
    m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, shop: 'dac', dac_handle: handle, status, ...extra }) });
  return { m, add };
}

test('the kits sent to DAC are the DAC kits you own, with their product page', async () => {
  const { m, add } = await legendMount();
  await add('Moon Eater', 'moon-eater', 'received');
  await add('Wild Bloom', 'wild-bloom', 'wishlist');
  await add('Typed In', null, 'started');
  const { kits, missing } = await m.api('/dac/kits');
  assert.equal(kits.length, 1, 'a wish list or unlinked kit was sent as if owned');
  assert.deepEqual(kits[0], { variant: '101', handle: 'moon-eater', sku: 'DAC-101S', name: 'Moon Eater' });
  assert.deepEqual(missing, []);
});

test('two copies of one kit are sent once, since they share one legend', async () => {
  const { m, add } = await legendMount();
  await add('Moon Eater', 'moon-eater', 'received');
  await add('Moon Eater', 'moon-eater', 'notReceived');
  assert.equal((await m.api('/dac/kits')).kits.length, 1);
});

/* The logbook is the source of truth. A sync adds legends and nothing else. */
test('bringing legends back changes nothing on any project', async () => {
  const { m, add } = await legendMount();
  const p = await add('Moon Eater', 'moon-eater', 'started',
    { date_ordered: '2026-03-01', date_received: '2026-03-10', date_started: '2026-04-01', price: 60 });
  const before = await m.api('/projects/' + p.id);

  const r = await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tk: { results: [{ variant: '101', state: 'marked', status: 'completed' }] },
      dd: { done: true, results: [
      { variant: '101', owned: true,
        colors: { status: 'available', codes: [{ code: '310', name: 'Black', hex: '000000' },
                                               { code: 'B5200', name: 'Snow White', hex: 'ffffff' }] } },
      // even if a result claimed a different status, nothing reads it
      { variant: '101', owned: true, status: 'completed' } ] } }) });
  assert.equal(r.legends, 1);

  const after = await m.api('/projects/' + p.id);
  for (const f of ['status', 'date_ordered', 'date_received', 'date_started', 'date_completed',
                   'price', 'progress', 'hours'])
    assert.deepEqual(after[f], before[f], `bringing legends back changed ${f}`);
});

test('a project shows its legend, and the stash can be searched by drill', async () => {
  const { m, add } = await legendMount();
  const moon = await add('Moon Eater', 'moon-eater', 'received');
  await add('Wild Bloom', 'wild-bloom', 'received');
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [
      { variant: '101', owned: true, colors: { status: 'available',
        codes: [{ code: '310', name: 'Black', hex: '000000' }, { code: '3865', name: 'Winter White', hex: 'f9f7f1' }] } },
      { variant: '202', owned: true, colors: { status: 'available',
        codes: [{ code: '3865', name: 'Winter White', hex: 'f9f7f1' }] } } ] } }) });

  const legend = await m.api('/projects/' + moon.id + '/legend');
  assert.equal(legend.colours.length, 2);
  assert.equal(legend.colours[0].hex, '#000000');

  const both = await m.api('/colours?q=3865');
  assert.deepEqual(both.results.map((x) => x.title).sort(), ['Moon Eater', 'Wild Bloom']);
  assert.equal((await m.api('/colours?q=310')).results.length, 1);
  assert.equal((await m.api('/colours?q=black')).results[0].title, 'Moon Eater',
               'searching by colour name finds nothing');
  assert.equal((await m.api('/colours?q=999')).results.length, 0);
});

/* DAC prints every kit's colours on its own page, for anyone. That is a
   better source than an account: it names each colour, and it answers for kits
   you have only wished for. */
const PAGE = (sku, shape, items, section = 'template--777__theme-bits') => `<html><body>
  <div id="shopify-section-template--777__header" class="shopify-section"></div>
  <div id="shopify-section-${section}" class="shopify-section">
  <dac-pdp-palette class="dac-pdp-palette"><details class="palette" data-shape="${shape}" data-palette-sku="${sku}">
    <summary data-palette-dialog="dac-palette-dialog-template--777__theme-bits-47423217107137"></summary>
    <div class="palette-body"><ul class="color-grid">${items.map(([code, name, hex]) => `
      <li title="${code} · ${name}"><span class="swatch" style="--shade:${hex}"></span><span>${code}</span></li>`).join('')}
    </ul><div class="palette-foot"></div></div></details></dac-pdp-palette></div></body></html>`;

test('drill colours come from the kits’ own pages, with no account and no ticking', async () => {
  const kits = [
    { ...DAC_KIT(1, 101, 'Moon Eater'), specHtml: PAGE('DAC-101S', 'square',
        [['310', 'Black', '#000000'], ['3865', 'Winter White', '#FBFBF9']]) },
    { ...DAC_KIT(2, 202, 'Wild Bloom'), specHtml: PAGE('DAC-202S', 'round', [['823', 'Navy Blue Dark', '#1B2853']]) },
    { ...DAC_KIT(3, 303, 'Coasters'), specHtml: '<html><body>no list here</body></html>' }];
  const m = await mount({ products: kits });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
  await idbDirect.del('meta', 'dacSection');
  const add = (title, handle, status) => m.api('/projects', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, shop: 'dac', dac_handle: handle, status }) });
  const moon = await add('Moon Eater', 'moon-eater', 'started');
  await add('Wild Bloom', 'wild-bloom', 'wishlist');      // never bought, still has colours
  await add('Coasters', 'coasters', 'received');

  const before = await m.api('/dac/palettes');
  assert.equal(before.total, 3, 'a kit you only wished for was left out');
  assert.equal(before.have, 0);

  const { job } = await m.api('/dac/palettes', { method: 'POST' });
  await m.until(async () => (await m.api('/jobs/' + job)).state !== 'running', 8000);
  const done = await m.api('/jobs/' + job);
  assert.equal(done.state, 'done', done.error || '');
  assert.deepEqual(done.result, { found: 2, none: 1, failed: 0, done: 3 });

  // nothing was signed into, and nothing was ticked
  assert.equal(m.dacScripts.length, 0, 'it went through a DAC account after all');
  assert.ok(m.net.some((u) => /section_id=template--777__theme-bits/.test(u)),
            'the second page was fetched whole rather than just the colours');

  const legend = await m.api('/projects/' + moon.id + '/legend');
  assert.deepEqual(legend.colours.map((c) => [c.code, c.name, c.hex]),
                   [['310', 'Black', '#000000'], ['3865', 'Winter White', '#fbfbf9']]);
  assert.equal(legend.shape, 'square');

  const wish = (await m.api('/projects')).find((x) => x.title === 'Wild Bloom');
  assert.equal((await m.api('/projects/' + wish.id + '/legend')).colours.length, 1,
               'a wish-list kit did not get its colours');

  const after = await m.api('/dac/palettes');
  assert.equal(after.have, 2, 'the kits with colours were not counted');
  assert.equal(after.candidates, 1, 'a kit whose page has no list is asked about again next time');

  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
});

/* DAC renames the section that holds the colours whenever it publishes a new
   theme. A saved name then 404s for every kit; it has to be noticed and learnt
   again, not quietly turn a whole run into nothing. */
test('a section name gone stale after a new DAC theme is learnt again, not fatal', async () => {
  const NEW = 'template--999__new-theme';
  const kits = [1, 2, 3].map((i) => ({ ...DAC_KIT(10 + i, 510 + i, 'Kit ' + i), section: NEW,
    specHtml: PAGE('DAC-' + (510 + i) + 'S', 'square', [['310', 'Black', '#000000']], NEW) }));
  const m = await mount({ products: kits });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'legends');
  await idbDirect.put('meta', 'template--111__old-theme', 'dacSection');   // learnt before the change
  for (const k of kits)
    await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: k.title, shop: 'dac', dac_handle: k.handle, status: 'received' }) });

  const { job } = await m.api('/dac/palettes', { method: 'POST' });
  await m.until(async () => (await m.api('/jobs/' + job)).state !== 'running', 8000);
  const r = (await m.api('/jobs/' + job)).result;
  assert.deepEqual(r, { found: 3, none: 0, failed: 0, done: 3 }, 'a stale section name lost the run');
  assert.equal(await idbDirect.get('meta', 'dacSection'), NEW, 'the new section name was not learnt');
  const asked = m.net.filter((u) => /section_id=/.test(u));
  assert.equal(asked.filter((u) => u.includes('old-theme')).length, 1,
               'the stale section was asked for again after it 404ed');
  assert.ok(asked.some((u) => u.includes(NEW)), 'the kits after the first did not use the new section');
  assert.ok(m.net.some((u) => /variant=511/.test(u)), 'the kit’s own variant was not asked for');
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
  await idbDirect.del('meta', 'dacSection');
});

test('a colour list for a different variant than yours is not kept', async () => {
  const kits = [{ ...DAC_KIT(20, 620, 'Two Sizes'),
                  specHtml: PAGE('DAC-SOMETHING-ELSE', 'square', [['310', 'Black', '#000000']]) }];
  const m = await mount({ products: kits });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'legends');
  await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Two Sizes', shop: 'dac', dac_handle: 'two-sizes', status: 'received' }) });
  const { job } = await m.api('/dac/palettes', { method: 'POST' });
  await m.until(async () => (await m.api('/jobs/' + job)).state !== 'running', 8000);
  assert.equal((await m.api('/jobs/' + job)).result.found, 0, 'another variant’s colours were kept');
  assert.equal((await m.api('/dac/palettes')).have, 0);
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'dacSection');
});

test('Settings fetches the colours without a DAC account, and shows how far it got', async () => {
  const kits = [{ ...DAC_KIT(4, 404, 'Sif'), specHtml: PAGE('DAC-404S', 'square', [['310', 'Black', '#000000']]) }];
  const m = await mount({ products: kits });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'legends');
  await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Sif', shop: 'dac', dac_handle: 'sif', status: 'received' }) });

  await m.go('#/settings');
  await m.tap('[data-act="getpalettes"]');
  await m.until(async () => (await m.api('/dac/palettes')).have === 1, 8000);
  assert.equal((await m.api('/colours')).legends, 1, 'the colours never reached the logbook');
  assert.equal(m.dacScripts.length, 0, 'Settings signed into DAC to do it');
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
});

/* The logbook's colour filters. Three kits: a blue one with fairy dust, a red
   one with aurora borealis, and one with no colour list at all. */
async function colourMount() {
  const m = await mount({ products: [DAC_KIT(1, 101, 'Moon Eater'), DAC_KIT(2, 202, 'Wild Bloom'),
                                     DAC_KIT(3, 303, 'No List')] });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
  const add = (title, handle, status, extra = {}) => m.api('/projects', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, shop: 'dac', dac_handle: handle, status, ...extra }) });
  await add('Moon Eater', 'moon-eater', 'started');
  await add('Wild Bloom', 'wild-bloom', 'received');
  await add('No List', 'no-list', 'received', { colors: 75 });
  const blue = (code, name) => ({ code, name, hex: '#253b73' });
  const red = (code, name) => ({ code, name, hex: '#c62828' });
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [
      { variant: '101', owned: true, colors: { status: 'available', codes: [
        { code: '310', name: 'Black', hex: '#000000' }, blue('336', 'Navy Blue'), blue('823', 'Dark Navy Blue'),
        blue('824', 'Very Dark Blue'), blue('825', 'Dark Blue'), blue('939', 'Very Dark Navy Blue'),
        { code: '161', name: 'Gray Blue', hex: '#788097', finish: 'Fairy Dust' }] } },
      { variant: '202', owned: true, colors: { status: 'available', codes: [
        { code: '310', name: 'Black', hex: '#000000' }, red('321', 'Red'), red('304', 'Medium Red'),
        red('498', 'Dark Red'), red('666', 'Bright Red'), { code: '6030', name: 'Pantone 1615', hex: '#6b3a2f' },
        { code: '105', name: 'Tan', hex: '#cb9051', finish: 'Aurora Borealis' },
        // written in lower case, as an account list has been known to
        { code: 'b5200', name: 'Snow White', hex: '#ffffff' }] } }] } }) });
  const done = async () => { await idbDirect.del('meta', 'legends'); await idbDirect.del('meta', 'drills'); };
  return { m, done };
}

test('the logbook filters by drill, colour family, specialty diamond and number of colours', async () => {
  const { m, done } = await colourMount();
  const rows = await m.api('/projects');
  const moon = rows.find((r) => r.title === 'Moon Eater');
  assert.deepEqual(moon.colour.leans, ['blues'], 'a blue kit does not lean blue');
  assert.deepEqual(moon.colour.finishes, ['Fairy Dust']);
  assert.equal(moon.colour.n, 7);
  assert.equal(rows.find((r) => r.title === 'No List').colour, null, 'a kit with no list was given colours');

  await m.go('#/');
  const titles = () => m.all('.card .name').map((n) => n.textContent).sort();
  await m.tap('[data-act="lbfilters"]');

  // a family
  await m.tap('[data-act="lbfamily"][data-k="reds"]');
  assert.deepEqual(titles(), ['Wild Bloom']);
  assert.ok(/1 kit has no colour list/.test(m.text()), 'the panel does not say a kit was left out');
  await m.tap('[data-act="lbfamily"][data-k="reds"]');
  assert.deepEqual(titles(), ['Moon Eater', 'No List', 'Wild Bloom']);

  // a specialty finish, in DAC's own words
  assert.ok(m.find('[data-act="lbfinish"][data-k="Fairy Dust"]'), 'the finishes in your kits are not offered');
  await m.tap('[data-act="lbfinish"][data-k="Aurora Borealis"]');
  assert.deepEqual(titles(), ['Wild Bloom']);
  await m.tap('[data-act="lbfinish"][data-k="Aurora Borealis"]');

  // how many colours: a kit with no list still has a count from its listing
  await m.tap('[data-act="lbncol"][data-k="many"]');
  assert.deepEqual(titles(), ['No List'], 'the count did not fall back to the listing');
  assert.ok(!/has no colour list/.test(m.text()), 'a count does not need a colour list, so nothing was left out');
  await m.tap('[data-act="lbncol"][data-k="many"]');

  // drills: every one picked must be in the kit
  await m.tap('[data-act="lbdrill"][data-k="310"]');
  assert.deepEqual(titles(), ['Moon Eater', 'Wild Bloom']);
  await m.until(() => m.find('[data-act="lbdrill"][data-k="336"]'));
  await m.tap('[data-act="lbdrill"][data-k="336"]');
  assert.deepEqual(titles(), ['Moon Eater'], 'two drills picked should mean kits with both');
  assert.ok(/kits with all of these/.test(m.text()), 'it does not say the drills must all be there');
  assert.equal(m.find('[data-act="lbfilters"] .n').textContent, '1', 'the drills count as one filter');
  await m.tap('[data-act="lbdrilloff"][data-k="336"]');
  assert.deepEqual(titles(), ['Moon Eater', 'Wild Bloom']);

  // they survive going somewhere and coming back, and Clear all takes them off
  await m.go('#/settings');
  await m.go('#/');
  assert.deepEqual(titles(), ['Moon Eater', 'Wild Bloom'], 'the drill filter was lost on the way back');
  await m.tap('[data-act="lbclear"]');
  assert.deepEqual(titles(), ['Moon Eater', 'No List', 'Wild Bloom']);
  assert.equal(m.find('[data-act="lbdrilloff"]'), null, 'Clear all left a drill picked');
  await done();
});

test('the drill box suggests your staples, and a code never matches inside a name', async () => {
  const { m, done } = await colourMount();
  const staples = (await m.api('/colours/drills')).drills;
  assert.equal(staples[0].code, '310', 'the drill in both kits is not offered first');
  assert.equal(staples[0].kits, 2);
  assert.deepEqual((await m.api('/colours/drills?q=161')).drills.map((d) => d.code), ['161'],
                   '161 found "Pantone 1615"');
  assert.deepEqual((await m.api('/colours/drills?q=navy')).drills.map((d) => d.code).sort(),
                   ['336', '823', '939'], 'a word does not search the names');

  await m.go('#/');
  await m.tap('[data-act="lbfilters"]');
  await m.until(() => m.find('#lbdsug [data-act="lbdrill"]'));
  assert.ok(/In most of your kits/.test(m.find('#lbdsug').textContent), 'the staples are not offered');
  const input = m.find('#lbdq');
  input.value = '6030';
  input.oninput();
  await m.until(() => m.find('#lbdsug [data-act="lbdrill"][data-k="6030"]'));
  await m.tap('#lbdsug [data-act="lbdrill"][data-k="6030"]');
  assert.deepEqual(m.all('.card .name').map((n) => n.textContent), ['Wild Bloom']);
  assert.ok(m.find('[data-act="lbdrilloff"][data-k="6030"] .sdot'), 'the picked drill does not show its colour');
  await m.tap('[data-act="lbclear"]');

  // a code typed in capitals finds one a list wrote in lower case
  const box = m.find('#lbdq');
  box.value = 'B5200';
  box.oninput();
  await m.until(() => m.all('#lbdsug [data-act="lbdrill"]').length === 1);
  assert.equal(m.find('#lbdsug [data-act="lbdrill"]').dataset.k.toUpperCase(), 'B5200');
  await m.tap('#lbdsug [data-act="lbdrill"]');
  assert.deepEqual(m.all('.card .name').map((n) => n.textContent), ['Wild Bloom'],
                   'b5200 in a list was not found by B5200');
  await m.tap('[data-act="lbclear"]');
  await done();
});

test('the drill finder can hand its drill to the logbook as a filter', async () => {
  const { m, done } = await colourMount();
  await m.go('#/colours');
  const input = m.find('#cq');
  input.value = '336';
  input.oninput();
  await m.until(() => m.find('[data-act="drillinlogbook"]'));
  await m.tap('[data-act="drillinlogbook"]');
  assert.equal(globalThis.location.hash, '#/');
  assert.deepEqual(m.all('.card .name').map((n) => n.textContent), ['Moon Eater']);
  assert.ok(m.find('[data-act="lbdrilloff"][data-k="336"]'), 'the logbook does not show which drill it is filtered by');
  await m.tap('[data-act="lbclear"]');
  await done();
});

test('a kit shows its whole drill list, with DAC\'s colours and what your other kits share', async () => {
  const { m, add } = await legendMount();
  await idbDirect.del('meta', 'legends');
  const moon = await add('Moon Eater', 'moon-eater', 'started');
  await add('Wild Bloom', 'wild-bloom', 'received');
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: {
      results: [{ variant: '101', owned: true, colors: { status: 'available', shape: 'square',
                   codes: ['310', 'AB972', 'Z743'] } },
                { variant: '202', owned: true, colors: { status: 'available', codes: ['310'] } }],
      options: { square: { data: [{ code: '310', name: 'Black', hex: '000000' }] } } } }) });

  const legend = await m.api('/projects/' + moon.id + '/legend');
  assert.deepEqual(legend.colours.map((c) => c.code), ['310', 'AB972', 'Z743'], 'the list is not in DAC\'s order');
  assert.deepEqual(legend.colours.map((c) => c.kind), ['plain', 'ab', 'special']);
  assert.equal(legend.colours[0].name, 'Black', 'DAC\'s drill list did not reach the kit');
  assert.equal(legend.colours[0].hex, '#000000');
  assert.equal(legend.colours[0].others, 1, 'it does not know another kit holds 310');
  assert.equal(legend.colours[1].others, 0);
  assert.equal(legend.shape, 'square');

  await m.go('#/p/' + moon.id);
  await m.tap('[data-go="#/p/' + moon.id + '/colours"]');
  await m.until(() => m.find('.drillrow'));
  assert.equal(m.all('.drillrow').length, 3, 'the whole drill list is not shown');
  const text = m.text();
  assert.ok(text.includes('Aurora borealis') && text.includes('Special finish'),
            'the kinds of drill are not named');
  assert.ok(text.includes('in 1 more'), 'it does not say which drills your other kits share');
  assert.equal(m.all('.drillshared').length, 1, 'a drill no other kit holds is labelled anyway');
  assert.ok(/Missing counts mean DAC has not published them or this list needs refreshing/.test(text),
            'the screen does not explain missing counts on old lists');

  await m.tap('.drillrow[data-k="310"]');
  assert.equal(globalThis.location.hash, '#/colours');
  await m.until(() => m.find('.drillhero'));
  assert.ok(m.text().includes('Black'), 'the finder does not show the colour\'s name');
  assert.match(m.find('.gem.big').getAttribute('style') || '', /#000000/, 'the finder gem is not the drill\'s colour');
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
});

/* 161 is a drill; "Pantone 1615" is the name DAC gives drill 6030. A search
   for a code must not find it inside another drill's name. */
test('searching for a drill code finds that code only, not a name with the number in it', async () => {
  const { m, add } = await legendMount();
  await idbDirect.del('meta', 'legends');
  await add('Moon Eater', 'moon-eater', 'received');
  await add('Wild Bloom', 'wild-bloom', 'received');
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [
      { variant: '101', owned: true, colors: { status: 'available',
        codes: [{ code: '161', name: 'Gray Blue', hex: '#788097' }] } },
      { variant: '202', owned: true, colors: { status: 'available',
        codes: [{ code: '6030', name: 'Pantone 1615', hex: '#6b3a2f' },
                { code: '310', name: 'Black', hex: '#000000' }] } }] } }) });

  const hits = (await m.api('/colours?q=161')).results;
  assert.deepEqual(hits.map((k) => [k.title, k.colour.code]), [['Moon Eater', '161']],
                   'a code search matched a number inside another drill’s name');
  // names are still searched for words
  assert.deepEqual((await m.api('/colours?q=black')).results.map((k) => k.colour.code), ['310']);
  assert.deepEqual((await m.api('/colours?q=pantone')).results.map((k) => k.colour.code), ['6030']);
  await idbDirect.del('meta', 'legends');
});

/* The summary lays every colour list side by side: the drills in the most
   kits, the ones only one kit uses, and the pair of kits that share the most. */
const colourSummaryMount = async () => {
  const { m, add } = await legendMount();
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
  const moon = await add('Moon Eater', 'moon-eater', 'completed',
    { date_ordered: '2026-01-05', date_received: '2026-01-12', date_started: '2026-02-01', date_completed: '2026-04-01' });
  const bloom = await add('Wild Bloom', 'wild-bloom', 'received',
    { date_ordered: '2025-06-01', date_received: '2025-07-01' });
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [
      { variant: '101', owned: true, colors: { status: 'available', codes: [
        { code: '310', name: 'Black', hex: '#000000' }, { code: '3865', name: 'Winter White', hex: '#fbfbf9' },
        { code: '105', name: 'Tan', hex: '#cb9051', finish: 'Aurora Borealis' }] } },
      { variant: '202', owned: true, colors: { status: 'available', codes: [
        { code: '310', name: 'Black', hex: '#000000' }, { code: '823', name: 'Navy Blue Dark', hex: '#1b2853' }] } }] } }) });
  return { m, moon, bloom };
};
const colourSummaryDone = async () => {
  await idbDirect.del('meta', 'legends');
  await idbDirect.del('meta', 'drills');
};

test('the summary shows the drills in the most kits, the one-offs and the palette twins', async () => {
  const { m, moon } = await colourSummaryMount();
  const c = (await m.api('/summary')).colours;
  assert.ok(c, 'the summary has nothing about colour');
  assert.equal(c.kits, 2);
  assert.equal(c.of, 2);
  assert.equal(c.distinct, 4);
  assert.deepEqual(c.common.map((x) => [x.code, x.name, x.kits]), [['310', 'Black', 2]]);
  assert.equal(c.oneOffs.count, 3);
  assert.deepEqual(c.oneOffs.sample.map((x) => [x.code, x.kit.title]),
                   [['105', 'Moon Eater'], ['823', 'Wild Bloom'], ['3865', 'Moon Eater']]);
  assert.deepEqual([c.twins.a.title, c.twins.b.title, c.twins.shared], ['Moon Eater', 'Wild Bloom', 1]);
  assert.deepEqual(c.finishes, [{ finish: 'Aurora Borealis', n: 1 }]);
  assert.equal(c.mostColours.id, moon.id);
  assert.equal(c.placed, 3, 'the drills in the finished kit are the ones placed');

  // a year only holds what was bought in it
  const y = (await m.api('/summary?year=2025')).colours;
  assert.equal(y.kits, 1, 'a kit bought in 2026 was counted in 2025');
  assert.equal(y.placed, 0, 'nothing was finished in 2025');
  await colourSummaryDone();
});

test('the summary’s colours are on the page, and a drill opens the finder', async () => {
  const { m } = await colourSummaryMount();
  await m.go('#/summary');
  const text = m.text();
  assert.ok(/Your staples/.test(text), 'the staples are not shown');
  assert.ok(/One-offs/.test(text), 'the one-offs are not shown');
  assert.ok(/Palette twins/.test(text), 'the palette twins are not shown');
  assert.ok(/From the colour lists of 2 of your 2 kits/.test(text), 'it does not say what it counted');
  await m.tap('.sumdrill[data-k="310"]');
  assert.equal(globalThis.location.hash, '#/colours');
  await m.until(() => m.find('.drillhero'));
  assert.equal(m.all('.drillgrid .colourhit').length, 2, 'the finder did not show both kits with 310');
  await colourSummaryDone();
});

test('with no colour lists the summary says nothing about colour', async () => {
  const { m } = await legendMount();
  await idbDirect.del('meta', 'legends');
  await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Moon Eater', shop: 'dac', dac_handle: 'moon-eater', status: 'received' }) });
  assert.equal((await m.api('/summary')).colours, null);
  await m.go('#/summary');
  assert.ok(!/Your staples|Palette twins/.test(m.text()), 'an empty colour section was drawn');
});

test('the summary times deliveries and the wait to be started, and says when you work', async () => {
  const m = await mount();
  await emptyLogbook(m);
  const quick = await m.seed({ title: 'Quick', status: 'completed', artist: 'Yuumei Art', shape: 'Square',
    date_ordered: '2026-01-01', date_received: '2026-01-04', date_started: '2026-01-05', date_completed: '2026-02-01' });
  await m.seed({ title: 'Slow', status: 'started', artist: 'Yuumei Art', shape: 'Round',
    date_ordered: '2026-01-01', date_received: '2026-02-20', date_started: '2026-04-20' });
  const waiting = await m.seed({ title: 'Waiting', status: 'received', artist: 'Chrissabug', shape: 'Square',
    date_ordered: '2025-01-01', date_received: '2025-01-10' });
  // Saturday 7 Feb and Saturday 14 Feb, and one short Tuesday in March
  for (const [on, minutes] of [['2026-02-07', 120], ['2026-02-14', 90], ['2026-03-03', 30]])
    await m.api(`/projects/${quick.id}/sessions`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on, minutes }) });

  const s = await m.api('/summary');
  assert.equal(s.records.quickestDelivery.title, 'Quick');
  assert.equal(s.records.quickestDelivery.value, 3);
  assert.equal(s.records.slowestDelivery.title, 'Slow');
  assert.equal(s.records.quickestStart.title, 'Quick');
  assert.equal(s.records.longestWaitToStart.title, 'Slow');
  assert.equal(s.records.longestWaitToStart.value, 59);
  assert.equal(s.records.longestUnstarted.id, waiting.id, 'the kit waiting longest to be started was missed');
  assert.deepEqual(s.favourites.busiestMonth, { month: '2026-02', hours: 3.5 });
  assert.deepEqual(s.favourites.weekday, { day: 6, hours: 3.5 }, 'Saturday should be the favourite day');
  assert.deepEqual(s.favourites.artists, [['Yuumei Art', 2], ['Chrissabug', 1]]);
  assert.equal(s.favourites.artistCount, 2);
  assert.deepEqual(s.favourites.shapes, { square: 2, round: 1 });

  // a kit still waiting is about today, so a past year does not name it
  assert.equal((await m.api('/summary?year=2025')).records.longestUnstarted, null);
  // a single month has only itself to be busiest of
  assert.equal((await m.api('/summary?year=2026&month=02')).favourites.busiestMonth, null);

  await m.go('#/summary');
  const text = m.text();
  assert.ok(/Quickest delivery/.test(text) && /Busiest month/.test(text) && /Favourite day/.test(text)
            && /Saturdays/.test(text) && /Drill shape/.test(text), 'the new records are not on the page');
});

test('Find a drill offers your commonest drills, shows the kits as covers, and filters by status', async () => {
  const { m, add } = await legendMount();
  await add('Moon Eater', 'moon-eater', 'started');
  await add('Wild Bloom', 'wild-bloom', 'received');
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dd: { results: [
      { variant: '101', owned: true, colors: { status: 'available', codes: ['310', '3865'] } },
      { variant: '202', owned: true, colors: { status: 'available', codes: ['3865'] } }] } }) });
  const top = (await m.api('/colours')).top;
  assert.equal(top[0].code, '3865', 'the drill both kits share is not first');
  assert.equal(top[0].kits, 2);

  await m.go('#/colours');
  await m.tap('.topdrill[data-code="3865"]');
  await m.until(() => m.find('.drillhero'));
  assert.match(m.find('.drillshare').textContent, /In 2 of your \d+ kits/);
  assert.equal(m.all('.drillgrid .colourhit').length, 2);
  assert.ok(m.find('.drillgrid .colourhit .thumb'), 'the kits are not shown as covers');
  // what you are working on comes first
  assert.match(m.all('.drillgrid .hitname')[0].textContent, /Moon Eater/);

  await m.tap('.stchip[data-st="received"]');
  assert.equal(m.all('.drillgrid .colourhit').length, 1, 'the status filter did not narrow the kits');
  assert.match(m.find('.drillgrid .hitname').textContent, /Wild Bloom/);
  await m.tap('.stchip[data-st=""]');
  assert.equal(m.all('.drillgrid .colourhit').length, 2, 'All did not bring every kit back');
});

test('a legend brought back later adds to the ones already kept', async () => {
  const { m, add } = await legendMount();
  await add('Moon Eater', 'moon-eater', 'received');
  await add('Wild Bloom', 'wild-bloom', 'received');
  const send = (results) => m.api('/dac/legends', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dd: { results } }) });
  await send([{ variant: '101', owned: true, colors: { status: 'available', codes: ['310'] } },
              { variant: '202', owned: true, colors: { status: 'checking' } }]);
  const second = await send([{ variant: '202', owned: true,
                               colors: { status: 'available', codes: ['3865'] } }]);
  assert.equal(second.total, 2, 'the second sync threw away the first one\'s legends');
});

test('Settings sends your DAC kits to the DAC screen, and a result becomes swatches', async () => {
  const { m, add } = await legendMount();
  const moon = await add('Moon Eater', 'moon-eater', 'received');
  m.answerConfirms(true);
  await m.go('#/settings');
  await m.tap('[data-act="dacsync"]');
  assert.equal(m.dacScripts.length, 1, 'nothing was handed to the DAC screen');
  const sent = m.dacScripts[0];
  assert.match(sent.tick, /"sku":"DAC-101S"/, 'the tick script does not carry the kit');
  assert.match(sent.tick, /probe: "\/products\/moon-eater"/, 'no signed-in page to fetch the sign-in details from');
  assert.ok(sent.legends.includes('"101"'), 'the legend script does not know which kit to read');

  // what the DAC screen would hand back
  await m.window.__dacSyncDone(JSON.stringify({ tk: { done: true, results: [{ variant: '101', state: 'marked' }] },
    dd: { done: true, results: [{ variant: '101', owned: true,
      colors: { status: 'available', codes: [{ code: '310', name: 'Black', hex: '000000' }] } }] } }));
  await m.settle();

  await m.go('#/p/' + moon.id);
  assert.ok(m.find('.swatch[data-k="310"]'), 'the kit does not show its drill colours');
  await m.tap('.swatch[data-k="310"]');
  assert.equal(globalThis.location.hash, '#/colours');
  assert.ok(m.text().includes('Moon Eater'), 'tapping a colour did not find the kit holding it');
});

/* "Already purchased" is a toggle: the first run touches only a few kits, so
   they can be checked on DAC before the rest are. */
test('the first run ticks only three kits, and the next does the rest', async () => {
  const kitsIn = ['a', 'b', 'c', 'd', 'e'].map((x, i) => DAC_KIT(10 + i, 900 + i, 'Kit ' + x));
  const m = await mount({ products: kitsIn });
  await m.sync();
  await emptyLogbook(m);
  // earlier tests have already had their trial; this one needs a fresh start
  await idbDirect.del('meta', 'dacTrial');
  for (const k of kitsIn)
    await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: k.title, shop: 'dac', dac_handle: k.handle, status: 'received' }) });
  m.answerConfirms(true);

  assert.equal((await m.api('/dac/kits')).piloted, false, 'sanity: this should be a first run');
  await m.go('#/settings');
  await m.tap('[data-act="dacsync"]');
  assert.match(m.dacScripts[0].tick, /limit: 3/, 'the first run was not a short trial');

  // the trial comes back having ticked some
  await m.window.__dacSyncDone(JSON.stringify({ tk: { done: true,
    results: m.dacScripts[0].kits.slice(0, 3).map((k) => ({ variant: k.variant, state: 'marked' })) },
    dd: { done: true, results: [] } }));
  await m.settle();
  await m.go('#/settings');
  await m.tap('[data-act="dacsync"]');
  assert.match(m.dacScripts[1].tick, /limit: null/, 'after the trial, the next run did not do them all');
});

test('declining the warning sends nothing to DAC', async () => {
  const { m, add } = await legendMount();
  await add('Moon Eater', 'moon-eater', 'received');
  m.answerConfirms(false);
  await m.go('#/settings');
  await m.tap('[data-act="dacsync"]');
  assert.equal(m.dacScripts.length, 0, 'it went ahead after being told no');
});

test('a sign-in closed early is said so, and changes nothing', async () => {
  const { m } = await legendMount();
  const before = (await m.api('/colours')).legends;   // the shim keeps earlier tests' lists
  await m.go('#/settings');
  await m.window.__dacSyncDone(null);
  await m.settle();
  const said = m.find('.toast');
  assert.ok(said && /closed before it finished/.test(said.textContent),
            'closing the DAC screen early went unremarked');
  assert.equal((await m.api('/colours')).legends, before, 'a cancelled sign-in changed the colour lists');
});

/* The app is compiled against Android's own stubs, which lack the method javac
   needs to build a lambda — so a lambda compiles fine on an ordinary JDK and
   then fails the real build with no useful message. None allowed. */
test('the Android source has no lambdas or method references', () => {
  const dir = new URL('../android/src/org/logbook/solo/', import.meta.url);
  for (const f of readdirSyncFs(dir).filter((n) => n.endsWith('.java'))) {
    const code = readFileSync(new URL(f, dir), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')      // comments
      .replace(/"(?:\\.|[^"\\])*"/g, '""');                          // strings
    assert.doesNotMatch(code, /\)\s*->|\w\s*->\s*[{\w(]/, `${f} has a lambda`);
    assert.doesNotMatch(code, /\w::\w/, `${f} has a method reference`);
  }
});

test('DAC sign-in and currency navigation wait for a deliberate Read orders tap', () => {
  const src = readFileSync(new URL('../android/src/org/logbook/solo/DacOrdersActivity.java', import.meta.url), 'utf8');
  const button = src.slice(src.indexOf('setText("Read orders")'), src.indexOf('web = new WebView'));
  const navigation = src.slice(src.indexOf('web.setWebViewClient'), src.indexOf('web.loadUrl(ACCOUNT)'));
  assert.match(button, /onClick[\s\S]*startScan\(\);/);
  assert.doesNotMatch(navigation, /startScan\(|evaluateJavascript\(/);
  assert.equal(src.match(/startScan\(\);/g)?.length, 1);
  assert.match(navigation, /onPageStarted[\s\S]*setEnabled\(false\)/);
  assert.match(navigation, /onPageFinished[\s\S]*isDac\(\)[\s\S]*setEnabled\(true\)/);
});

/* Ticking is a toggle. A kit the account owns but DAC has no colour list for
   yet would otherwise be pressed again on every run: off, then back on. */
test('the DAC screen skips every kit the account already owns, not only the ones with colours', () => {
  const src = readFileSync(new URL('../android/src/org/logbook/solo/DacActivity.java', import.meta.url), 'utf8');
  const have = src.slice(src.indexOf('private static JSONArray haveFrom'));
  const body = have.slice(0, have.indexOf('\n    }'));
  assert.match(body, /optBoolean\("owned"\)/, 'kits already owned are not skipped');
  assert.doesNotMatch(body, /"available"/, 'a kit without a colour list is still ticked every run');
});

/* A kit that could not be ticked is only fixable if its page can be seen. */
test('a kit that could not be ticked leaves a report on the phone, kept whole', async () => {
  const { m } = await legendMount();
  await m.go('#/settings');
  await m.window.__dacSyncDone(JSON.stringify({
    tk: { done: true, results: [{ variant: '101', state: 'failed', name: 'Moon Eater',
              error: 'someone@example.com refused', reply: 'https://cdn.example/ap.js' }] },
    dd: { done: true, results: [] } }));
  await m.settle();
  const report = m.downloads.find((d) => d.name === 'dac-report.json');
  assert.ok(report, 'no report was saved');
  assert.match(report.text, /cdn\.example\/ap\.js/, 'the report does not say what the page loaded');
  assert.match(report.text, /someone@example\.com/, 'the report was altered on the way to the phone');
  assert.match(m.find('.toast').textContent, /1 not done/);
});

/* "Already ticked" proves nothing about whether pressing works — a bug once made
   every kit look already ticked. Only a press seen to work ends the trial. */
test('a run where every kit looked already ticked does not end the trial', async () => {
  const kitsIn = ['p', 'q', 'r', 's'].map((x, i) => DAC_KIT(40 + i, 940 + i, 'Trial ' + x));
  const m = await mount({ products: kitsIn });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'dacTrial');
  for (const k of kitsIn)
    await m.api('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: k.title, shop: 'dac', dac_handle: k.handle, status: 'received' }) });
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tk: { results: kitsIn.slice(0, 3).map((k) => ({ variant: String(k.variants[0].id), state: 'skipped' })) },
                           dd: { done: true, results: [] } }) });
  assert.equal((await m.api('/dac/kits')).piloted, false, 'a run that pressed nothing was taken as a successful trial');
  await m.api('/dac/legends', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tk: { results: [{ variant: '940', state: 'marked' }] }, dd: { done: true, results: [] } }) });
  assert.equal((await m.api('/dac/kits')).piloted, true, 'a press seen to work did not end the trial');
});

/* "It said it worked, but it did not" is exactly when a report is needed. */
test('every run leaves a report, including one where everything said it worked', async () => {
  const { m } = await legendMount();
  const before = m.downloads.length;
  await m.go('#/settings');
  await m.window.__dacSyncDone(JSON.stringify({
    tk: { done: true, results: [{ variant: '101', state: 'marked', name: 'Moon Eater' }] }, dd: { done: true, results: [] } }));
  await m.settle();
  assert.ok(m.downloads.slice(before).some((d) => d.name === 'dac-report.json'),
            'a run where every kit said "ticked" left no report');
});

/* Earlier builds ended the trial on results that were not true. */
test('a trial ended by an earlier build does not count', async () => {
  const { m, add } = await legendMount();
  await add('Moon Eater', 'moon-eater', 'received');
  await idbDirect.put('meta', { done: true, at: '2026-09-19' }, 'dacTrial');   // how 3.29 left it
  assert.equal((await m.api('/dac/kits')).piloted, false, 'an old, untrustworthy trial was honoured');
});


for (const width of [390, 1028]) test(`updated drill counts and regular/special Summary at ${width}px`, async () => {
  const page = PAGE('DAC-101S', 'square', [
    ['211', 'Light Lavender · 1,234 drills', '#E3CBE3'],
    ['Z211', 'Light Lavender · Fairy Dust · 37 drills', '#E3CBE3'],
    ['216', 'Lavender · 22 drills', '#ABCDEF'],
    ['AB216', 'Lavender · Aurora Borealis · 9 drills', '#ABCDEF']
  ]).replace('<div class="palette-body">', '<div class="palette-body"><strong>1,302 drills in this design</strong>');
  const m = await mount({ width, products: [
    { ...DAC_KIT(1, 101, 'Moon Eater'), specHtml: page },
    { ...DAC_KIT(2, 202, 'Missing List'), specHtml: '<html>No palette</html>' }
  ] });
  await m.sync();
  await emptyLogbook(m);
  await idbDirect.del('meta', 'drills');
  const moon = await m.seed({ title: 'Moon Eater', shop: 'dac', dac_handle: 'moon-eater',
    status: 'received', date_ordered: '2026-01-01', drills: 9999 });
  await m.seed({ title: 'Missing List', shop: 'dac', dac_handle: 'missing-list', status: 'received' });
  const wish = await m.seed({ title: 'Wish copy', shop: 'dac', dac_handle: 'moon-eater', status: 'wishlist' });
  await idbDirect.put('meta', { 101: { from: 'page', codes: [{ code: '211', name: 'Old name' }], at: '2026-01-01' } }, 'legends');
  assert.equal((await m.api('/dac/palettes')).candidates, 1);
  await m.go('#/settings');
  await m.tap('[data-act="refreshpalettes"]');
  await m.until(async () => (await m.api('/legends'))['101'].codes[0].count === 1234, 8000);
  await m.until(async () => !(await m.api('/dac/palettes')).running, 8000);
  const legend = await m.api(`/projects/${moon.id}/legend`);
  assert.equal(legend.totalDrills, 1302);
  assert.deepEqual(legend.colours.map((c) => c.count), [1234, 22, 9, 37]);
  assert.equal((await m.api(`/projects/${moon.id}`)).drills, 9999, 'refresh overwrote kit details');
  await m.go(`#/p/${moon.id}/colours`);
  assert.match(m.text(), /1,234 drills/);
  assert.match(m.text(), /1,302 drills/);
  assert.match(m.text(), /approximate and exclude extra drills/);
  const summary = (await m.api('/summary')).colours.regularSpecial;
  assert.deepEqual(summary.map((k) => k.id), [moon.id]);
  assert.ok(!summary.some((k) => k.id === wish.id));
  assert.deepEqual(summary[0].pairs.map((p) => p.code), ['211', '216']);
  assert.equal((await m.api('/summary?year=2025')).colours, null);
  await m.go('#/summary');
  assert.equal(m.all('.regularspecial').length, 1);
  assert.match(m.text(), /211 \+ Z211/);
  assert.match(m.text(), /216 \+ AB216/);
  await m.tap('.regularspecial');
  assert.equal(globalThis.location.hash, `#/p/${moon.id}/colours`);

  // A removed product must not erase a saved list or its counts.
  await idbDirect.put('meta', { ...(await m.api('/legends')), 202: { from: 'page', codes: [{ code: '310', count: 42 }] } }, 'legends');
  const { job } = await m.api('/dac/palettes?all=1', { method: 'POST' });
  await m.until(async () => (await m.api('/jobs/' + job)).state === 'done', 8000);
  assert.equal((await m.api('/legends'))['202'].codes[0].count, 42);

  // Actual backup UI output, restored through the same route as an old backup.
  await m.go('#/settings');
  await m.tap('[data-act="backup"]');
  await m.until(() => m.downloads.some((d) => d.name === 'dazzle-diary-backup.json'));
  const file = JSON.parse(m.downloads.find((d) => d.name === 'dazzle-diary-backup.json').text);
  assert.equal(file.legends['101'].codes[0].count, 1234);
  await idbDirect.del('meta', 'legends');
  await m.api('/restore', { method: 'POST', body: JSON.stringify(file) });
  const back = (await m.api('/legends'))['101'];
  assert.equal(back.codes[0].count, 1234);
  assert.equal(back.totalDrills, 1302);
  assert.equal(back.from, 'page');
  await colourSummaryDone();
});

for (const width of [390, 1028]) test(`catalogue previews open the original image when zoomed at ${width}px`, async () => {
  const m = await mount({ width });
  await m.sync();
  await emptyLogbook(m);
  await m.go('#/browse');
  await m.tap('[data-act="pickcat"]');
  await m.until(() => globalThis.location.hash !== '#/browse');
  const preview = m.find('#formshots img').getAttribute('src');
  assert.equal(new URL(preview).searchParams.get('width'), '900');
  await m.tap('#formshots img');
  const original = m.find('.lb-slide img').getAttribute('src');
  assert.equal(new URL(original).searchParams.get('width'), null);
  assert.equal(new URL(original).pathname, new URL(preview).pathname);
});

test('level-two cached covers are replaced through the original fetch path without reusing immutable URLs', async () => {
  const urls = ['https://cdn.shopify.com/kit_900x.jpg?v=7&width=900',
    'https://www.diamondartclub.com/cdn/shop/files/detail.jpg?v=8&height=600'];
  const m = await mount({ products: [{ ...DAC_KIT(1, 101, 'Moon Eater'), images: urls.map(src => ({ src })) }] });
  await m.sync();
  await emptyLogbook(m);
  const p = await m.seed({ title: 'Moon Eater', shop: 'dac', dac_handle: 'moon-eater' });
  const old = ['dac-moon-eater.jpg', 'dac-moon-eater-1.jpg'];
  const row = await idbDirect.get('projects', p.id);
  Object.assign(row, { cover: 'own-kept.jpg', covers: JSON.stringify(['own-kept.jpg', ...old]), cover_hifi: 2 });
  await idbDirect.put('projects', row);
  m.files.set('covers/own-kept.jpg', Buffer.from('personal photo'));
  for (const name of old) m.files.set('covers/' + name, Buffer.from('old thumbnail'));
  assert.equal((await m.api('/projects/upgrade-covers')).candidates, 1);

  // One failed download must leave the whole saved gallery usable and retryable.
  const fetchImage = globalThis.fetch;
  globalThis.fetch = async (u, opts) => String(u).includes('detail.jpg')
    ? { ok: false, status: 503 } : fetchImage(u, opts);
  try {
    assert.equal((await m.api('/projects/upgrade-covers', { method: 'POST' })).upgraded, 0);
    assert.deepEqual((await idbDirect.get('projects', p.id)).covers, row.covers);
    assert.equal((await m.api('/projects/upgrade-covers')).candidates, 1);
  } finally { globalThis.fetch = fetchImage; }

  m.net.length = 0;
  assert.equal((await m.api('/projects/upgrade-covers', { method: 'POST' })).upgraded, 1);
  const updated = await idbDirect.get('projects', p.id);
  const names = JSON.parse(updated.covers);
  assert.equal(updated.cover, 'own-kept.jpg');
  assert.equal(m.files.get('covers/own-kept.jpg').toString(), 'personal photo');
  assert.deepEqual(names, ['own-kept.jpg', 'dac-moon-eater-full3.jpg', 'dac-moon-eater-1-full3.jpg']);
  assert.ok(names.slice(1).every(name => m.files.has('covers/' + name) && !old.includes(name)));
  assert.ok(m.net.includes('https://cdn.shopify.com/kit.jpg?v=7'));
  assert.ok(m.net.includes('https://www.diamondartclub.com/cdn/shop/files/detail.jpg?v=8'));
  assert.equal((await m.api('/projects/upgrade-covers')).candidates, 0);
  await m.go('#/p/' + p.id);
  await m.tap('.shots img[data-i="1"]');
  assert.equal(m.all('.lb-slide img')[1].getAttribute('src'), '/covers/dac-moon-eater-full3.jpg');
});

for (const width of [390, 1028]) test(`DAC scan reviews new kits and fills existing projects at ${width}px`, async () => {
  const { dacOrder, orderLine, scanResult } = await import('./dacordersfixture.mjs');
  const m = await mount({ width, products: [DAC_KIT(1, 101, 'Moon Eater'), DAC_KIT(2, 202, 'Wild Bloom')] });
  await m.sync();
  await emptyLogbook(m);
  const logged = await m.seed({ title: 'Wild Bloom', status: 'started', shop: 'dac', dac_handle: 'wild-bloom',
    artist: 'My correction', date_ordered: '2026-01-02', progress: 42, price: 30, price_source: 'you', notes: 'Keep this' });
  // A matching title at another merchant must not consume the DAC purchase.
  const other = await m.seed({ title: 'Moon Eater', status: 'received', shop: 'mdd', notes: 'Other shop' });
  let script = null;
  m.window.LogbookNative.dacOrders = value => { script = value; return true; };
  await m.go('#/import');
  assert.ok(m.find('[data-act="dacorders"]'));
  await m.tap('[data-act="dacorders"]');
  assert.match(script, /logbook-export-orders/);
  assert.doesNotMatch(script, /navigator\.share|update_purchased/);
  const data = JSON.stringify(scanResult([dacOrder(), dacOrder({ id: '124', name: '#124', lines: [orderLine('Wild Bloom')] })]));
  const before = await m.api('/projects');
  await m.window.__dacOrdersDone(data);
  assert.match(m.text(), /Review import/);
  assert.deepEqual(await m.api('/projects'), before, 'reading a scan changed projects before review');
  const preview = await m.api('/import/dac-preview', { method: 'POST', body: data });
  const moon = preview.kits.find(k => k.title === 'Moon Eater');
  const wild = preview.kits.find(k => k.title === 'Wild Bloom');
  assert.equal(moon.duplicate, false);
  assert.equal(moon.price, 44);
  assert.equal(moon.status, 'notReceived');
  assert.equal(wild.duplicateId, logged.id);
  assert.equal(wild.priceUpdate.yours, true);
  assert.equal(wild.fills.date_ordered, undefined);
  assert.equal(wild.fills.order_ref, '#124');

  await m.tap('[data-act="commit"]');
  await m.until(() => location.hash === '#/');
  assert.equal((await m.api('/projects')).length, 3);
  // A second scan recognises the newly added kit and offers the remaining gaps.
  await m.go('#/import');
  await m.window.__dacOrdersDone(data);
  await m.tap('[data-act="itab"][data-k="dupe"]');
  await m.tap('[data-act="importfill"]');
  const after = await m.api('/projects/' + logged.id);
  assert.equal(after.order_ref, '#124');
  assert.deepEqual([after.status, after.progress, after.price, after.artist, after.notes, after.date_ordered],
    ['started', 42, 30, 'My correction', 'Keep this', '2026-01-02']);
  assert.equal((await m.api('/projects/' + other.id)).order_ref, other.order_ref);
  const again = await m.api('/import/dac-preview', { method: 'POST', body: data });
  assert.equal(again.summary.newKits, 0, 'repeated scanning offered a duplicate');
  assert.equal(again.summary.fillable, 0);
});

test('DAC scan cancellation, errors, empty accounts and old hosts leave the logbook alone', async () => {
  const m = await mount();
  await m.sync();
  await m.go('#/import');
  assert.equal(m.find('[data-act="dacorders"]'), null, 'unsupported hosts show an unusable scan button');
  m.window.LogbookNative.dacOrders = () => false;
  await m.go('#/import');
  await m.tap('[data-act="dacorders"]');
  assert.ok(!m.find('[data-act="dacorders"]').disabled);
  const before = await m.api('/projects');
  for (const data of [null, 'not json', JSON.stringify({ error: 'Network unavailable' }), JSON.stringify({ done: false })]) {
    await m.window.__dacOrdersDone(data);
    await m.settle();
    assert.ok(!broke(m));
    assert.ok(m.find('[data-act="dacorders"]'), 'cannot retry a failed scan');
    assert.deepEqual(await m.api('/projects'), before);
  }
  await m.window.__dacOrdersDone(JSON.stringify({ done: true, version: 1, orders: [] }));
  assert.match(m.text(), /No active orders/);
  assert.deepEqual(await m.api('/projects'), before);
});

test('DAC scan keeps the purchase amount and currency together when filling or correcting a price', async () => {
  const { dacOrder, scanResult } = await import('./dacordersfixture.mjs');
  const m = await mount();
  await m.sync();
  await emptyLogbook(m);
  const p = await m.seed({ title: 'Moon Eater', shop: 'dac', currency: 'USD', price: null });
  const data = JSON.stringify(scanResult([dacOrder()]));
  let preview = await m.api('/import/dac-preview', { method: 'POST', body: data });
  assert.equal(preview.kits[0].fills.currency, 'GBP');
  await m.api('/import/fill', { method: 'POST', body: { kits: preview.kits } });
  let row = await m.api('/projects/' + p.id);
  assert.deepEqual([row.price, row.currency], [44, 'GBP']);
  // Equal numerals in different currencies are still a price correction.
  await idbDirect.put('projects', { ...row, currency: 'USD', price_source: 'catalogue' });
  preview = await m.api('/import/dac-preview', { method: 'POST', body: data });
  assert.equal(preview.summary.priceChanges, 0, 'a currency switch is excluded from bulk updates');
  assert.deepEqual(preview.kits[0].currencyChange, { from: 'USD', allowed: true });
  const bulk = await m.api('/import/prices', { method: 'POST', body: { kits: preview.kits } });
  assert.equal(bulk.updated, 0);
  await m.api('/import/prices', { method: 'POST',
    body: { kits: preview.kits, confirmCurrency: preview.kits[0].key } });
  row = await m.api('/projects/' + p.id);
  assert.deepEqual([row.price, row.currency], [44, 'GBP']);
});

for (const width of [390, 1028]) test(`DAC scan recovers encoded kit titles and accounts for every order at ${width}px`, async () => {
  const { dacOrder, orderLine, scanResult } = await import('./dacordersfixture.mjs');
  const title = "Painter's Garden & Sky";
  const m = await mount({ width, products: [DAC_KIT(1, 101, title), DAC_KIT(2, 202, 'Moon Eater'),
    { ...DAC_KIT(3, 303, 'Wax'), product_type: 'Wax', variants: [{ id: 303, title: 'Default Title', price: '5' }] }] });
  await m.sync();
  await emptyLogbook(m);
  const logged = await m.seed({ title: 'Moon Eater', shop: 'dac', price: 17, currency: 'USD', price_source: 'order' });
  const data = JSON.stringify(scanResult([
    dacOrder({ lines: [orderLine('Painter&#39;s Garden &amp; Sky - 41&quot; x 20&quot; / Square / 84,904')] }),
    dacOrder({ name: '#124', formatted_total: '$44.00' }),
    dacOrder({ name: '#125', cancelled: true }),
    dacOrder({ name: '#126', line_count: 2, lines: [orderLine('&lt;img src=x onerror=alert(1)&gt;'), orderLine('Wax')] })
  ]));
  const preview = await m.api('/import/dac-preview', { method: 'POST', body: data });
  assert.equal(preview.summary.orders, 4);
  assert.equal(preview.summary.cancelledOrders, 1);
  assert.equal(preview.summary.newKits, 1);
  assert.equal(preview.summary.skipped, 2);
  const recovered = preview.kits.find(k => k.title === title);
  assert.equal(recovered.price, 44);
  const moon = preview.kits.find(k => k.title === 'Moon Eater');
  assert.equal(moon.duplicateId, logged.id);
  assert.equal(moon.price, null, 'unknown currency must not fall back to catalogue pricing');
  assert.equal(moon.priceUpdate, undefined);
  await m.api('/import/fill', { method: 'POST', body: { kits: preview.kits } });
  const filled = await m.api('/projects/' + logged.id);
  assert.equal(filled.date_ordered, '2026-09-24');
  assert.deepEqual([filled.price, filled.currency], [17, 'USD']);
  await m.go('#/import');
  await m.window.__dacOrdersDone(data);
  assert.match(m.text(), /cancelled order was read/);
  assert.match(m.text(), /items and dates are included/);
  await m.tap('[data-act="itab"][data-k="skipped"]');
  assert.match(m.text(), /Not matched to the catalogue/);
  assert.match(m.text(), /Tools and supplies/);
  assert.doesNotMatch(m.text(), /Not canvas kits/);
  assert.equal(m.find('img[onerror]'), null, 'decoded merchant text became executable markup');
  await m.tap('[data-act="itab"][data-k="new"]');
  await m.tap('[data-act="commit"]');
  await m.until(() => location.hash === '#/');
  const added = (await m.api('/projects')).find(p => p.title === title);
  assert.ok(added, 'the recovered kit could not be imported');
  assert.equal(added.price, 44);
});

for (const width of [390, 1028]) {
  test(`stash forecast is a Summary headline tile at ${width}px`, async () => {
    const m = await mount({ width });
    await emptyLogbook(m);
    await m.seed({ title: 'First finished', status: 'completed', drills: 1000,
      date_started: '2020-01-15', date_completed: '2020-02-01' });
    await m.seed({ title: 'Next', status: 'received', drills: 13000 });
    const forecast = (await m.api('/summary')).forecast;
    assert.ok(forecast.totalMonths > 12);
    await m.go('#/summary');
    const box = m.find('.tiles #stash-forecast');
    assert.ok(box, 'the estimate must be one of the large top tiles');
    assert.equal(box.querySelector('.big').textContent,
      Math.floor(forecast.totalMonths / 12).toLocaleString('en-GB') + 'y ' + forecast.totalMonths % 12 + 'm');
    assert.match(box.textContent, /estimated to finish your stash/);
    assert.match(box.textContent, /drills\/month/);
    await m.tap('[data-act="sumyear"][data-k="2020"]');
    assert.equal(m.find('#stash-forecast'), null, 'a whole-stash forecast is only in All time');
    await m.tap('[data-act="sumyear"][data-k=""]');
    assert.ok(m.find('#stash-forecast'));
    await m.go('#/settings');
    assert.equal(m.find('#stash-forecast'), null);
    await emptyLogbook(m);
    await m.seed({ title: 'No start', status: 'received', drills: 1000 });
    await m.go('#/summary');
    assert.equal(m.find('#stash-forecast .big').textContent, '—');
    assert.match(m.find('#stash-forecast').textContent, /start date/);
  });
}
