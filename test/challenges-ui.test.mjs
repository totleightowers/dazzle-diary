/**
 * Challenges, driven the way a finger drives them: switch the logbook over,
 * build a rule by tapping, and watch kits move between its sections as the
 * logbook underneath changes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './mount.mjs';
import * as idbDirect from '../app/local/idb.js';

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const broke = (m) => /Something went wrong/.test(m.text());

async function fresh(width = 390) {
  const m = await mount({ width });
  for (const p of await m.api('/projects')) await m.api('/projects/' + p.id, { method: 'DELETE' });
  await idbDirect.del('meta', 'challenges');
  return m;
}
const section = (m, k) => {
  const el = m.find(`.group[data-ch="${k}"]`);
  return el ? [...el.querySelectorAll('.card .name')].map((n) => n.textContent).sort() : [];
};
const setDate = async (m, id, value) => {
  const el = m.find('#' + id);
  el.value = value;
  await el.onchange({ target: el });
  await m.settle();
};

for (const width of [390, 1028]) {
  test(`a challenge is built by tapping and then read as three sections at ${width}px`, async () => {
    const m = await fresh(width);
    const panda = await m.seed({ title: 'Panda Cafe', artist: 'Art by Julia', status: 'started', date_started: '2025-11-01' });
    await m.seed({ title: 'Moonlit Tea', artist: 'Art by Julia', status: 'received' });
    await m.seed({ title: 'Ramen Night', artist: 'Art by Julia', status: 'wishlist' });
    await m.seed({ title: 'Onihime', artist: 'MM', status: 'received' });

    await m.go('#/');
    assert.equal(m.find('.topbar.plain h1').textContent, 'Dazzle Diary');
    assert.equal(m.find('[data-act="mode"][data-k="stash"]').getAttribute('aria-pressed'), 'true');
    await m.tap('[data-act="mode"][data-k="challenges"]');
    assert.equal(m.find('.topbar.plain h1').textContent, 'Dazzle Diary');
    assert.match(m.text(), /No challenges yet/);

    await m.tap('[data-go="#/challenge/new"]');
    assert.ok(!broke(m));
    assert.match(m.find('#chtotal').textContent, /^3 kits/, 'an empty rule is every owned kit');

    // saving without a name is refused, and nothing is created
    await m.tap('[data-act="cbsave"]');
    assert.deepEqual(await m.api('/challenges'), []);

    m.find('#chname').value = 'Art by Julia along';
    await m.tap('[data-act="cbaddcond"]');
    await m.tap('[data-act="cbfield"][data-k="artist"]');
    await m.tap('[data-act="cbval"][data-k="Art by Julia"]');
    assert.match(m.find('#chtotal').textContent, /^2 kits/, 'the wish-list kit is not owned');
    assert.equal(m.find('#chread').textContent, 'Eligible: Artist is Art by Julia.');
    assert.equal(m.find('#chname').value, 'Art by Julia along', 'tapping wiped the name');
    await m.tap('[data-act="cbclose"]');

    await m.tap('[data-act="cbreq"][data-k="drills"]');
    await setDate(m, 'chfrom', '2026-01-01');
    await setDate(m, 'chto', '2026-01-31');
    await m.tap('[data-act="cbsave"]');

    /* Back on the logbook, already on the challenge that was just made. The
       app goes back through history, which this harness does not navigate, so
       the return is made here the way the phone would make it. */
    await m.go('#/');
    await m.until(() => m.find('.group[data-ch]'));
    assert.equal(m.find('[data-act="mode"][data-k="challenges"]').getAttribute('aria-pressed'), 'true');
    assert.match(m.find('.chip[data-act="chpick"]').textContent, /Art by Julia along\s*2/);
    assert.deepEqual(section(m, 'eligible'), ['Moonlit Tea', 'Panda Cafe']);
    assert.deepEqual(section(m, 'going'), []);

    // a kit bought after the challenge was made joins it; one sold unfinished leaves it
    const late = await m.seed({ title: 'Bubble Tea Bunny', artist: 'Art by Julia', status: 'received' });
    await m.go('#/');
    assert.deepEqual(section(m, 'eligible'), ['Bubble Tea Bunny', 'Moonlit Tea', 'Panda Cafe']);
    await m.api('/projects/' + late.id, json('PATCH', { sold_price: 25 }));
    await m.go('#/');
    assert.deepEqual(section(m, 'eligible'), ['Moonlit Tea', 'Panda Cafe']);

    // drills go down in January: the kit is in progress for the challenge
    await m.api(`/projects/${panda.id}/sessions`, json('POST', { on: '2026-01-12', minutes: 40 }));
    await m.go('#/');
    assert.deepEqual(section(m, 'eligible'), ['Moonlit Tea']);
    assert.deepEqual(section(m, 'going'), ['Panda Cafe']);

    // finished months after the dates, it is completed under the challenge all the same
    await m.api('/projects/' + panda.id, json('PATCH', { status: 'completed', date_completed: '2026-06-12' }));
    await m.go('#/');
    assert.deepEqual(section(m, 'done'), ['Panda Cafe']);
    assert.match(m.find('#chcount').textContent, /1 of 2 completed/);

    // and the stash is one tap away, untouched
    await m.tap('[data-act="mode"][data-k="stash"]');
    assert.ok(m.find('#q'), 'the stash did not come back');
    assert.equal(m.all('.group[data-ch]').length, 0);
    await m.tap('[data-act="mode"][data-k="stash"]');
  });
}

test('a challenge can be edited and deleted, and the kits are left alone', async () => {
  const m = await fresh();
  await m.seed({ title: 'Onihime', artist: 'MM', status: 'received' });
  await m.seed({ title: 'Kitsune', artist: 'MM', status: 'received' });
  const c = await m.api('/challenges', json('POST', { name: 'Tiffany challenge', req: 'finish',
    groups: [{ mode: 'all', conds: [{ f: 'artist', vals: ['MM'] }] }] }));

  await m.go('#/challenge/' + c.id);
  assert.equal(m.find('#chname').value, 'Tiffany challenge');
  assert.match(m.find('#chtotal').textContent, /^2 kits/);
  // narrow it to the one painting
  await m.tap('[data-act="cbaddcond"]');
  await m.tap('[data-act="cbfield"][data-k="title"]');
  await m.tap('[data-act="cbval"][data-k="Onihime"]');
  assert.match(m.find('#chtotal').textContent, /^1 kit /);
  // the same two conditions as "any of these" is both kits again
  await m.tap('[data-act="cbgmode"][data-k="any"]');
  assert.match(m.find('#chtotal').textContent, /^2 kits/);
  await m.tap('[data-act="cbgmode"][data-k="all"]');
  await m.tap('[data-act="cbsave"]');
  const saved = (await m.api('/challenges'))[0];
  assert.equal(saved.summary, 'Eligible: Artist is MM and Title is Onihime.');
  assert.deepEqual(saved.sections.eligible.length, 1);

  await m.go('#/challenge/' + c.id);
  m.answerConfirms(false);
  await m.tap('[data-act="cbdelete"]');
  assert.equal((await m.api('/challenges')).length, 1, 'saying no deleted it anyway');
  m.answerConfirms(true);
  await m.tap('[data-act="cbdelete"]');
  assert.deepEqual(await m.api('/challenges'), []);
  assert.equal((await m.api('/projects')).length, 2, 'deleting a challenge deleted kits');
});

test('kits no rule can describe are picked by hand, and a number is set with the stepper', async () => {
  const m = await fresh();
  const a = await m.seed({ title: 'Starry Night', artist: 'Vincent van Gogh', status: 'received' });
  await m.seed({ title: 'Scorpio', artist: 'Auclair Studio', status: 'received',
                 width_in: 70 / 2.54, height_in: 130 / 2.54 });
  await m.seed({ title: 'Small One', artist: 'Auclair Studio', status: 'received',
                 width_in: 30 / 2.54, height_in: 40 / 2.54 });

  await m.go('#/challenge/new');
  m.find('#chname').value = 'Summer With the Masters';
  await m.tap('[data-act="cbpicks"]');
  await m.tap(`[data-act="cbpickkit"][data-k="${a.id}"]`);
  assert.match(m.find('#chtotal').textContent, /^1 kit /, 'hand-picks alone are the whole challenge');
  assert.equal(m.find('#chread').textContent, 'Eligible: 1 kit added manually.');

  // length + width of at least 200 cm, then stepped down until the small one fits
  await m.tap('[data-act="cbaddcond"]');
  await m.tap('[data-act="cbfield"][data-k="size"]');
  assert.equal(m.find('#chnum').textContent, '200');
  assert.match(m.find('#chtotal').textContent, /^2 kits/);
  for (let i = 0; i < 13; i++) await m.tap('[data-act="cbstep"][data-k="-1"]');
  assert.equal(m.find('#chnum').textContent, '70');
  assert.match(m.find('#chtotal').textContent, /^3 kits/);
  await m.tap('[data-act="cbdel"]');
  await m.tap('[data-act="cbsave"]');

  const saved = (await m.api('/challenges'))[0];
  assert.deepEqual(saved.picks, [a.id]);
  // a kit that is deleted leaves the challenges it was picked into
  await m.api('/projects/' + a.id, { method: 'DELETE' });
  assert.deepEqual((await m.api('/challenges'))[0].picks, []);
});

test('challenges travel in the backup, and hand-picks find their kits on the other side', async () => {
  const m = await fresh();
  const p = await m.seed({ title: 'Starry Night', artist: 'Vincent van Gogh', status: 'received' });
  await m.api('/challenges', json('POST', { name: 'Masters', picks: [p.id] }));
  await m.go('#/settings');
  await m.tap('[data-act="backup"]');
  await m.until(() => m.downloads.some((d) => d.name === 'dazzle-diary-backup.json'));
  const file = JSON.parse(m.downloads.find((d) => d.name === 'dazzle-diary-backup.json').text);
  assert.equal(file.challenges.length, 1);
  assert.equal(file.challenges[0].sections, undefined, 'the backup carries the rule, not the working-out');

  // onto a phone where the same kit has a different id
  await m.api('/projects/' + p.id, { method: 'DELETE' });
  await idbDirect.del('meta', 'challenges');
  await m.seed({ title: 'In the way', status: 'received' });
  const r = await m.api('/restore', { method: 'POST', body: JSON.stringify(file) });
  assert.equal(r.challenges, 1);
  const back = (await m.api('/challenges'))[0];
  const kit = (await m.api('/projects')).find((x) => x.title === 'Starry Night');
  assert.notEqual(kit.id, p.id);
  assert.deepEqual(back.picks, [kit.id]);
  assert.deepEqual(back.sections.eligible, [kit.id]);
  // restoring the same file again does not make a second copy
  assert.equal((await m.api('/restore', { method: 'POST', body: JSON.stringify(file) })).challenges, 0);
  assert.equal((await m.api('/challenges')).length, 1);
});

test('a preset fills the whole challenge in, with its notes and a link to the rules', async () => {
  const m = await fresh();
  await m.seed({ title: 'Scorpio', artist: 'Auclair Studio', status: 'received', width_in: 70 / 2.54, height_in: 130 / 2.54 });
  await m.seed({ title: 'Small One', artist: 'Auclair Studio', status: 'received', width_in: 30 / 2.54, height_in: 40 / 2.54 });

  await m.go('#/challenge/new');
  const chips = m.all('[data-act="cbpreset"]').map((c) => c.textContent.replace(/&amp;/g, '&'));
  for (const name of ['Refresh Your Stash 2026', '26 for 26', 'Art by Julia DP-along 2026', 'Fairy Tales & Folklore 2026',
                      'Summer With the Masters 2026', 'Mega Drill Challenge 2027', 'Artists in Waiting 2027', 'Tiffany Fan Art'])
    assert.ok(chips.includes(name), `no preset for ${name}`);

  await m.tap(`[data-act="cbpreset"][data-k="${chips.indexOf('Mega Drill Challenge 2027')}"]`);
  assert.equal(m.find('#chname').value, 'Mega Drill Challenge 2027');
  assert.equal(m.find('#chfrom').value, '2027-01-01');
  assert.match(m.find('#chnotes').textContent, /at least 200 cm/);
  assert.match(m.find('#chlink').value, /^https:\/\/www\.tiktok\.com\//);
  assert.equal(m.find('#chread').textContent, 'Eligible: Canvas size (L + W) ≥ 200 cm.');
  assert.match(m.find('#chtotal').textContent, /^1 kit /);

  // a link that is not a web address is refused, not quietly dropped
  const link = m.find('#chlink');
  link.value = 'see the video'; link.oninput({ target: link });
  await m.tap('[data-act="cbsave"]');
  assert.deepEqual(await m.api('/challenges'), []);
  link.value = 'https://example.com/rules'; link.oninput({ target: link });
  await m.tap('[data-act="cbsave"]');
  await m.go('#/');
  assert.match(m.find('.chnotes').textContent, /QueenConfetti/);
  assert.equal(m.find('a.chlink').getAttribute('href'), 'https://example.com/rules');
  // editing an existing challenge does not offer to overwrite it with a preset
  await m.go('#/challenge/' + (await m.api('/challenges'))[0].id);
  assert.equal(m.all('[data-act="cbpreset"]').length, 0);
  await m.tap('[data-act="mode"][data-k="stash"]').catch(() => {});
});

test('an ongoing challenge over the oldest of the stash says so, and is complete when none are left', async () => {
  const m = await fresh();
  const old = await m.seed({ title: 'Oldest', status: 'received', date_ordered: '2021-05-01' });
  for (const [t, d] of [['Second', '2022-05-01'], ['Third', '2023-05-01'], ['Newest', '2024-05-01']])
    await m.seed({ title: t, status: 'received', date_ordered: d });

  await m.go('#/challenge/new');
  await setDate(m, 'chfrom', '2026-01-01');
  await setDate(m, 'chto', '2026-12-31');
  m.find('#chname').value = 'Refresh';
  await m.tap('[data-act="cbongoing"]');
  assert.equal(m.find('#chto').value, '', 'ongoing did not clear the end date');
  await m.tap('[data-act="cbaddcond"]');
  await m.tap('[data-act="cbfield"][data-k="rankAge"]');
  assert.equal(m.find('#chread').textContent, 'Eligible: Oldest 25% of stash.');
  assert.match(m.find('#chtotal').textContent, /^1 kit /);
  // by number instead of share, and from the other end
  await m.tap('[data-act="cbunit"][data-k="count"]');
  assert.equal(m.find('#chnum').textContent, '10');
  await m.tap('[data-act="cbunit"][data-k="pct"]');
  await m.tap('[data-act="cbop"][data-k="bottom"]');
  assert.equal(m.find('#chread').textContent, 'Eligible: Newest 25% of stash.');
  await m.tap('[data-act="cbop"][data-k="top"]');
  await m.tap('[data-act="cbclose"]');

  // and "bought before" a date, set with the date box
  await m.tap('[data-act="cbaddcond"]');
  await m.tap('[data-act="cbfield"][data-k="bought"]');
  await setDate(m, 'chdate', '2022-01-01');
  assert.match(m.find('#chread').textContent, /and Purchase date before 1 Jan 2022\.$/);
  await m.tap('[data-act="cbsave"]');
  await m.go('#/');
  assert.match(m.find('.chmeta').textContent, /From 01 Jan 2026 · Ongoing/);
  assert.equal(m.find('.chdone'), null);
  assert.deepEqual(section(m, 'eligible'), ['Oldest']);

  await m.api('/projects/' + old.id, json('PATCH', { status: 'completed', date_started: '2026-02-01', date_completed: '2027-03-01' }));
  await m.go('#/');
  assert.deepEqual(section(m, 'done'), ['Oldest']);
  assert.equal(m.find('.chdone').textContent, 'Complete');
  assert.match(m.find('.chip[data-act="chpick"]').textContent, /Complete/);
  await m.tap('[data-act="mode"][data-k="stash"]');
});

test('kits to complete: finish 2 from a pool of 4, and the challenge is complete', async () => {
  const m = await fresh();
  const ids = [];
  for (const t of ['One', 'Two', 'Three', 'Four'])
    ids.push((await m.seed({ title: t, artist: 'Pool', status: 'received' })).id);

  await m.go('#/challenge/new');
  assert.equal(m.find('#chtarget').textContent, 'All');
  await m.tap('[data-act="cbtarget"][data-k="1"]');
  await m.tap('[data-act="cbtarget"][data-k="1"]');
  await m.tap('[data-act="cbtarget"][data-k="1"]');
  await m.tap('[data-act="cbtarget"][data-k="-1"]');
  assert.equal(m.find('#chtarget').textContent, '2');
  m.find('#chname').value = 'Two from four';
  await setDate(m, 'chfrom', '2026-01-01');
  m.find('#chname').value = 'Two from four';
  await m.tap('[data-act="cbsave"]');
  assert.equal((await m.api('/challenges'))[0].target, 2);

  await m.go('#/');
  assert.match(m.find('#chcount').textContent, /0 of 2 completed/);
  assert.match(m.find('.chmeta').textContent, /Goal: 2 kits/);
  assert.match(m.find('.chip[data-act="chpick"]').textContent, /0\/2/);

  const finish = (id, day) => m.api('/projects/' + id, json('PATCH',
    { status: 'completed', date_started: '2026-02-01', date_completed: day }));
  await finish(ids[0], '2026-03-01');
  await m.go('#/');
  assert.match(m.find('.chip[data-act="chpick"]').textContent, /1\/2/);
  assert.equal(m.find('.chdone'), null);
  await finish(ids[1], '2026-04-01');
  await m.go('#/');
  assert.match(m.find('#chcount').textContent, /2 of 2 completed/);
  assert.equal(m.find('.chdone').textContent, 'Complete');
  assert.deepEqual(section(m, 'eligible'), ['Four', 'Three'], 'the rest of the pool is still listed');

  // stepping back below 1 returns to All
  await m.go('#/challenge/' + (await m.api('/challenges'))[0].id);
  await m.tap('[data-act="cbtarget"][data-k="-1"]');
  await m.tap('[data-act="cbtarget"][data-k="-1"]');
  assert.equal(m.find('#chtarget').textContent, 'All');
  await m.tap('[data-act="mode"][data-k="stash"]').catch(() => {});
});

test('one condition, or one value of a condition, can be removed on its own', async () => {
  const m = await fresh();
  const a = await m.seed({ title: 'Alpha', artist: 'Ann', status: 'received', shape: 'Square', cover: 'alpha.jpg' });
  await m.seed({ title: 'Beta', artist: 'Bob', status: 'received', shape: 'Round' });
  await m.seed({ title: 'Gamma', artist: 'Cat', status: 'received', shape: 'Square' });
  const c = await m.api('/challenges', json('POST', { name: 'Trim me', groups: [{ mode: 'all', conds: [
    { f: 'artist', vals: ['Ann', 'Bob', 'Cat'] }, { f: 'shape', vals: ['Square'] }] }] }));

  await m.go('#/challenge/' + c.id);
  assert.match(m.find('#chtotal').textContent, /^2 kits/);
  assert.equal(m.all('[data-act="cbdelval"]').length, 3, 'each of the three artists should be removable');
  assert.equal(m.all('[data-act="cbdelcond"]').length, 2);

  // one value goes; the condition and its other values stay
  await m.tap('[data-act="cbdelval"][data-k="Cat"]');
  assert.equal(m.find('#chread').textContent, 'Eligible: Artist is Ann or Bob and Drill shape is Square.');
  assert.match(m.find('#chtotal').textContent, /^1 kit /);

  // one condition goes; the other stays in the group
  await m.tap('[data-act="cbdelcond"][data-c="1"]');
  assert.equal(m.find('#chread').textContent, 'Eligible: Artist is Ann or Bob.');
  assert.match(m.find('#chtotal').textContent, /^2 kits/);
  // with one value left there is nothing to list separately: the row's own × removes it
  await m.tap('[data-act="cbdelval"][data-k="Bob"]');
  assert.equal(m.all('[data-act="cbdelval"]').length, 0);
  await m.tap('[data-act="cbdelcond"][data-c="0"]');
  assert.equal(m.find('#chread').textContent, 'Eligible: all kits in stash.');

  // kits offered for adding manually show their cover
  await m.tap('[data-act="cbpicks"]');
  const row = m.find(`[data-act="cbpickkit"][data-k="${a.id}"]`);
  assert.ok(row.querySelector('.chthumb'), 'no preview beside the kit');
  assert.match(row.querySelector('.chthumb img').getAttribute('src'), /alpha\.jpg\?thumb=1$/);
});

test('ticking a kit in the manual list does not move it', async () => {
  const m = await fresh();
  const ids = {};
  for (const t of ['Alpha', 'Beta', 'Gamma', 'Delta'])
    ids[t] = (await m.seed({ title: t, artist: 'X', status: 'received' })).id;
  await m.go('#/challenge/new');
  await m.tap('[data-act="cbpicks"]');
  const order = () => m.all('[data-act="cbpickkit"] .t').map((n) => n.textContent);
  assert.deepEqual(order(), ['Alpha', 'Beta', 'Delta', 'Gamma']);
  await m.tap(`[data-act="cbpickkit"][data-k="${ids.Gamma}"]`);
  assert.deepEqual(order(), ['Alpha', 'Beta', 'Delta', 'Gamma'], 'the ticked kit jumped');
  assert.equal(m.find(`[data-act="cbpickkit"][data-k="${ids.Gamma}"]`).getAttribute('aria-pressed'), 'true');
  // closed and opened again, what is already added leads the list
  await m.tap('[data-act="cbpicks"]');
  await m.tap('[data-act="cbpicks"]');
  assert.deepEqual(order(), ['Gamma', 'Alpha', 'Beta', 'Delta']);
});

test('rows in the manual list cannot be squeezed shorter than their pictures', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('.chpick {'), css.indexOf('}', css.indexOf('.chpick {')));
  assert.match(rule, /flex:\s*0 0 auto/, 'a row in a scrolling column shrinks unless told not to');
});

test('ticking a kit far down the manual list keeps the list where it was', async () => {
  const m = await fresh();
  let last;
  for (let i = 1; i <= 12; i++) last = await m.seed({ title: `Kit ${String(i).padStart(2, '0')}`, artist: 'X', status: 'received' });
  await m.go('#/challenge/new');
  await m.tap('[data-act="cbpicks"]');
  m.find('#chpicks').scrollTop = 480;
  await m.tap(`[data-act="cbpickkit"][data-k="${last.id}"]`);
  assert.equal(m.find('#chpicks').scrollTop, 480, 'the list went back to the top');
  assert.equal(m.find(`[data-act="cbpickkit"][data-k="${last.id}"]`).getAttribute('aria-pressed'), 'true');
});
