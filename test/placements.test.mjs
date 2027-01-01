import test from 'node:test';
import assert from 'node:assert/strict';
import { placements } from '../app/core/placements.js';
import { mount } from './mount.mjs';
import * as db from '../app/local/idb.js';

const project = { id: 1, status: 'completed', drills: 1000,
  date_started: '2026-12-30', date_completed: '2027-01-02' };
const event = (on, from, to, extra = {}) => ({ project_id: 1, on, from, to, ...extra });
const totals = (p, history, periods) => periods.map(key => placements([p], history, key).placed);
const newYear = ['2026-12', '2027-01', '2026', '2027', null];

test('a dated split across New Year counts changes once and honours a corrected kit count', () => {
  const events = [event('2027-01-01', 40, 100, { drills: 1000 }),
    event('2026-12-31', 0, 40, { drills: 900 })];
  assert.deepEqual(totals(project, events, newYear), [400, 600, 400, 600, 1000]);
  assert.equal(placements([project], events, '2027').estimated, false);
  // Completing by status after the last dated change must only add the remainder.
  assert.deepEqual(totals(project, events.slice(1), newYear), [400, 600, 400, 600, 1000]);
  // Correcting the completion date later must never add a second canvas.
  const later = { ...project, date_completed: '2027-02-01' };
  assert.deepEqual(totals(later, events, ['2027-02', '2027']), [0, 600]);
});

test('pre-history progress and an on-hold painting with no events both survive year filtering', () => {
  const rows = [
    { ...project, date_started: '2026-08-27', date_completed: '2026-10-28', drills: 48001 },
    { id: 2, status: 'onHold', date_started: '2026-08-02', progress: 60, drills: 42000,
      updated_at: '2027-01-04T10:00:00Z', holds: '[{"held":"2026-08-15","restarted":null}]' },
    { ...project, id: 3, date_started: '2026-08-19', date_completed: '2026-10-26', drills: 12000 }
  ];
  const changes = [event('2026-09-07', 16, 50), event('2026-10-28', 50, 100),
    event('2026-09-30', 30, 50, { project_id: 3 }), event('2026-10-26', 50, 100, { project_id: 3 })];
  const read = period => placements(rows, changes, period);
  assert.equal(read('2026').placed, 85201);
  assert.equal(read(null).placed, read('2026').placed);
  assert.equal(read('2027').placed, 0);
  assert.equal(read('2026-08').estimated, true);
  assert.equal(read('2026-10').estimated, false);
  assert.equal(['08','09','10'].reduce((n, month) => n + read('2026-' + month).placed, 0), 85201);
});

test('legacy finishes split by inclusive days with leap days, overlapping holds and later imports', () => {
  assert.deepEqual(totals(project, [], newYear), [500, 500, 500, 500, 1000]);
  const held = { ...project, holds: [{ held: '2026-12-31', restarted: '2027-01-01' },
    { held: '2026-12-30', restarted: '2027-01-01' }] };
  assert.deepEqual(totals(held, [event('2027-02-02', 0, 100)], newYear), [0, 1000, 0, 1000, 1000]);
  const leap = { ...project, drills: 300, date_started: '2024-02-28', date_completed: '2024-03-01' };
  assert.deepEqual(totals(leap, [], ['2024-02','2024-03']), [200,100]);
  const partial = { ...project, status: 'started', date_completed: null, progress: 30, updated_at: '2027-01-02T09:00:00Z' };
  assert.deepEqual(totals(partial, [], newYear), [150, 150, 150, 150, 300]);
});

test('fractional shares cannot lose a drill or leave a phantom undated balance', () => {
  const p = { id: 1, status: 'started', drills: 1001, progress: 50,
    date_started: '2026-08-21', updated_at: '2027-02-08' };
  const all = placements([p], []);
  assert.equal(all.undated, 0);
  assert.equal(all.placed, 501);
  assert.equal(totals(p, [], all.dates).reduce((a,b) => a+b, 0), 501);
  assert.equal(totals(p, [], ['2026','2027']).reduce((a,b) => a+b, 0), 501);
});

test('a correction takes back only the excess, including across years', () => {
  const partial = { ...project, status: 'started', date_completed: null, progress: 25 };
  const events = [event('2026-12-31', 0, 40), event('2027-01-01', 40, 60), event('2027-01-02', 60, 25)];
  assert.deepEqual(totals(partial, events, newYear), [250, 0, 250, 0, 250]);
  events.push(event('2027-01-03', 25, 50));
  assert.deepEqual(totals({ ...partial, progress: 50 }, events, newYear), [400, 100, 400, 100, 500]);
});

test('only unassigned drills stay in All time and exclusions apply to every period', () => {
  const undated = { id: 2, status: 'started', drills: 400, progress: 50 };
  const rows = [undated, { ...project, status: 'abandoned', progress: 80 },
    { ...project, id: 3, status: 'wishlist', progress: 90 },
    { ...project, id: 4, status: 'gifted' }, { ...project, id: 5, status: 'destashed' }];
  const changes = [event('2026-12-31', 0, 80), event('2027-01-01', 0, 90, { project_id: 3 })];
  assert.equal(placements(rows, changes).undated, 200);
  assert.equal(placements(rows, changes).placed, 2200);
  for (const year of ['2026', '2027']) assert.equal(placements(rows, changes, year).placed, 1000);
});

test('an inferred middle year and progress-only months appear in Summary and recap', async () => {
  const m = await mount({ catalogue: false });
  await db.put('projects', { ...project, title: 'Across years', drills: 3670,
    date_started: '2025-12-31', date_completed: '2027-01-01' });
  await db.put('projects', { id: 2, status: 'started', title: 'Other work', drills: 100, progress: 50 });
  await db.put('progress', event('2024-06-02', 0, 50, { project_id: 2 }));
  const year = await m.api('/summary?year=2026');
  assert.deepEqual(year.years, ['2027', '2026', '2025', '2024']);
  assert.equal(year.months.length, 12);
  assert.equal(year.totals.placed, 3650);
  assert.equal(year.totals.done, 0);
  assert.deepEqual((await m.api('/summary?year=2024')).months, ['06']);
  await m.go('#/summary');
  await m.tap('[data-act="sumyear"][data-k="2026"]');
  assert.match(m.text(), /3,650/);
  assert.match(m.text(), /Some placements are estimated/);
  await m.tap('[data-act="summonth"][data-k="02"]');
  assert.equal(m.find('.drill-total').textContent, '280');
  await m.go('#/recap/2026-02');
  assert.match(m.find('#recap-copy').textContent, /280 drills placed/);
});
