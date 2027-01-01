import { parseHolds, wasCompleted } from './status.js';

const DAY = 86400000;
const percent = n => Math.min(100, Math.max(0, Number(n) || 0));
const eligible = p => p.status !== 'wishlist' && p.status !== 'abandoned';
const progress = p => wasCompleted(p) ? 100 : percent(p.progress);
const count = p => Math.max(0, Number(p.drills) || 0);

export function placedOn(rows) {
  return Math.round(rows.reduce((n, p) => n + (eligible(p) ? count(p) * progress(p) / 100 : 0), 0));
}

// Use UTC day numbers for calendar arithmetic so a daylight-saving change
// never changes a month's share. Invalid or missing dates have no weight.
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value) ? ms / DAY : null;
}
const monthOf = d => new Date(d * DAY).toISOString().slice(0, 7);

// Divide an unrecorded interval into active calendar days per month.
// A hold includes the day it began and ends just before the restart day.
function activeMonths(start, end, holds) {
  const weights = new Map();
  let cursor = start;
  function until(limit) {
    while (cursor < limit) {
      const date = new Date(cursor * DAY);
      const next = Math.min(limit, date.setUTCMonth(date.getUTCMonth() + 1, 1) / DAY);
      const key = monthOf(cursor);
      weights.set(key, (weights.get(key) || 0) + next - cursor);
      cursor = next;
    }
  }
  for (const { held, restarted } of holds) {
    if (held > end) break;
    until(held);
    cursor = Math.max(cursor, restarted ?? end + 1);
  }
  until(end + 1);
  return weights;
}

function projectMonths(p, events) {
  const start = day(p.date_started);
  const finish = wasCompleted(p) ? day(p.date_completed) : null;
  const holds = parseHolds(p).map(h => ({ held: day(h.held), restarted: day(h.restarted) }))
    .filter(h => h.held != null && (h.restarted == null || h.restarted >= h.held))
    .sort((a, b) => a.held - b.held);
  const months = new Map();
  function add(key, delta, estimated) {
    if (!delta) return;
    const entry = months.get(key) || { amount: 0, estimated: false };
    entry.amount += delta;
    entry.estimated ||= estimated;
    months.set(key, entry);
  }

  // Only infer missing progress. A dated edit retains its own month, even
  // when no other changes were logged for months either side of it.
  function spread(delta, from, to) {
    if (!delta || to == null) return;
    if (delta < 0 || from == null || from >= to) return add(monthOf(to), delta, true);
    const weights = activeMonths(from, to, holds);
    const days = [...weights.values()].reduce((a, b) => a + b, 0);
    if (!days) return add(monthOf(to), delta, true);
    for (const [key, weight] of weights) add(key, delta * weight / days, true);
  }

  let last = null, previous = 0;
  for (const event of events) {
    const on = day(event.on);
    // A backdated finish is stronger evidence than the later import date.
    if (on == null || (finish != null && on > finish)) continue;
    const before = percent(event.from), after = percent(event.to);
    const from = last == null ? start : last + 1;
    spread(before - previous, from, from != null && from < on ? on - 1 : on);
    add(event.on.slice(0, 7), after - before, false);
    previous = after;
    last = on;
  }

  // A manual finish may have no final 100% event. For older partial
  // paintings use the saved snapshot, never today's moving date.
  const end = finish ?? day(p.date_gifted) ?? day(p.date_destashed)
    ?? holds.find(h => h.restarted == null)?.held
    ?? (start == null ? null : day(String(p.updated_at || p.created_at || '').slice(0, 10)))
    ?? last ?? start;
  spread(progress(p) - previous, last == null ? start : last + 1,
    last != null && end < last ? last : end);

  // Net edits within each month first. A later downward correction removes
  // the most recent placements instead of producing a negative month.
  let correction = 0;
  for (const key of [...months.keys()].sort().reverse()) {
    const entry = months.get(key);
    const net = entry.amount - correction;
    correction = Math.max(0, -net);
    entry.amount = Math.max(0, net);
  }
  return months;
}

// Build one timeline before filtering. Year totals are sums of the same
// whole-drill buckets shown on the month tiles and recaps.
export function placements(rows, history, period = null) {
  const byProject = new Map();
  for (const x of history) {
    if (!byProject.has(x.project_id)) byProject.set(x.project_id, []);
    byProject.get(x.project_id).push(x);
  }
  const months = new Map(), datedRows = [];
  for (const p of rows) {
    if (!eligible(p) || !count(p) || !progress(p)) continue;
    const events = (byProject.get(p.id) || []).sort((a, b) =>
      String(a.on).localeCompare(String(b.on)) || String(a.at || '').localeCompare(String(b.at || ''))
      || (a.id || 0) - (b.id || 0));
    const timeline = projectMonths(p, events);
    if (timeline.size) datedRows.push(p);
    for (const [key, entry] of timeline) {
      if (!entry.amount) continue;
      const bucket = months.get(key) || { drills: 0, estimated: false };
      // Apply corrected kit counts consistently, even if older events had
      // only an estimate or no drill count when the percentage was saved.
      bucket.drills += count(p) * entry.amount / 100;
      bucket.estimated ||= entry.estimated;
      months.set(key, bucket);
    }
  }
  const dates = [...months.keys()].sort();
  // Round the running balance rather than each share. Anchor the last
  // month to the original total so fractional days cannot lose half a drill.
  const dated = placedOn(datedRows);
  let cumulative = 0, placed = 0, estimated = false;
  for (const key of dates) {
    const bucket = months.get(key);
    const before = Math.round(cumulative);
    cumulative += bucket.drills;
    if (period && key.startsWith(period)) {
      const after = key === dates[dates.length - 1] ? dated : Math.round(cumulative);
      placed += after - before;
      estimated ||= bucket.estimated;
    }
  }
  const total = placedOn(rows);
  return { placed: period ? placed : total, dates, estimated,
    undated: total - dated };
}
