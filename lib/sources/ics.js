import ical from 'node-ical';
import { groupFor, formatTime } from '../today.js';
import { fetchFeed, feedProblem } from '../safe-fetch.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Events repeating this often would mean thousands of copies a day.
const TOO_OFTEN = new Set(['HOURLY', 'MINUTELY', 'SECONDLY', 4, 5, 6]);
const isAllDay = (ev) => ev.datetype === 'date' || Boolean(ev.start?.dateOnly);

// node-ical gives date-only values as local-midnight Dates; read local components.
function dateOnlyKey(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function toItem(ev, start, end, bounds, { source, kind }) {
  const allDay = isAllDay(ev);
  let inToday;
  if (allDay) {
    const startKey = dateOnlyKey(start);
    // DTEND for date values is exclusive; no DTEND means a single day.
    const endKey = end && dateOnlyKey(end) > startKey ? dateOnlyKey(end) : null;
    inToday = endKey ? startKey <= bounds.dateKey && bounds.dateKey < endKey : startKey === bounds.dateKey;
  } else {
    const last = end || start;
    inToday = last.getTime() === start.getTime()
      ? start >= bounds.start && start < bounds.end
      : start < bounds.end && last > bounds.start;
  }
  if (!inToday) return null;

  // A timed event that began before today has no meaningful start time today.
  const carriedOver = !allDay && start < bounds.start;
  let time = null;
  if (!allDay && !carriedOver) {
    time = formatTime(start);
    if (end && end.getTime() !== start.getTime()) time += ` – ${formatTime(end)}`;
  } else if (carriedOver && end < bounds.end) {
    time = `Until ${formatTime(end)}`;
  }
  return {
    id: '',
    source,
    kind,
    title: ev.summary ? String(ev.summary.val ?? ev.summary) : '(untitled)',
    start: allDay ? bounds.start.toISOString() : start.toISOString(),
    end: allDay || !end ? null : end.toISOString(),
    allDay,
    overdue: false,
    group: groupFor(allDay || carriedOver ? null : start, allDay || carriedOver),
    time,
  };
}

const isCancelled = (ev) => String(ev.status || '').toUpperCase() === 'CANCELLED';
const exdateKeys = (d, allDay) => (allDay ? [dateOnlyKey(d)] : [d.toISOString()]);

export function parseIcsForToday(icsText, bounds, { source, kind }) {
  const parsed = ical.sync.parseICS(icsText);
  const opts = { source, kind };
  const items = [];

  for (const ev of Object.values(parsed)) {
    if (ev.type !== 'VEVENT' || !ev.start || isCancelled(ev)) continue;

    // Events repeating every hour or more often would mean thousands of copies a day: skip them.
    if (ev.rrule && TOO_OFTEN.has(ev.rrule.options?.freq)) continue;
    if (!ev.rrule) {
      const item = toItem(ev, ev.start, ev.end, bounds, opts);
      if (item) items.push(item);
      continue;
    }

    const allDay = isAllDay(ev);
    const duration = ev.end ? ev.end.getTime() - ev.start.getTime() : 0;
    const exdate = ev.exdate || {};
    const overrides = ev.recurrences || {};
    const from = new Date(bounds.start.getTime() - DAY_MS - duration);
    const to = new Date(bounds.end.getTime() + DAY_MS);

    // One malformed repeating event is skipped, not the whole calendar.
    let instances;
    try { instances = ev.rrule.between(from, to, true); } catch { continue; }
    for (const inst of instances) {
      const keys = exdateKeys(inst, allDay);
      if (keys.some((k) => exdate[k] || overrides[k])) continue; // excluded, or replaced by an override
      const end = ev.end ? new Date(inst.getTime() + duration) : null;
      const item = toItem(ev, inst, end, bounds, opts);
      if (item) items.push(item);
    }

    // Moved occurrences may land today even if their original slot was another day.
    const seen = new Set();
    for (const ov of Object.values(overrides)) {
      if (!ov.start || seen.has(ov) || isCancelled(ov)) continue;
      seen.add(ov);
      const item = toItem(ov, ov.start, ov.end, bounds, opts);
      if (item) items.push(item);
    }
  }

  return items.sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

// Plain-language reasons a calendar link fails, shown on the page and in the logs.
// They never include the link itself, which is private.
export function httpProblem(status) {
  if (status === 404 || status === 410) return 'Feed link not found. It may have been reset; copy a fresh one';
  if (status === 401 || status === 403) return 'Feed link is private or expired. Copy a fresh one';
  return `HTTP ${status}`;
}

export function urlProblem(url) {
  try {
    const u = new URL(String(url).trim().replace(/^webcal:\/\//i, 'https://'));
    return u.protocol === 'https:' ? null : 'Link must start with https:// or webcal://';
  } catch {
    return 'That is not a link. Paste the full feed address';
  }
}

export const notCalendar = (text) => !/BEGIN:VCALENDAR/i.test(String(text).slice(0, 2000))
  ? 'The link opened a web page, not a calendar feed. Use the feed link that ends in .ics'
  : null;

export async function fetchIcsSource({ name, url, kind }, bounds, fetchImpl = fetch) {
  if (!url) return { name, configured: false, ok: true, items: [], error: null };
  const bad = urlProblem(url);
  if (bad) return { name, configured: true, ok: false, items: [], error: bad };
  const got = await fetchFeed(url, fetchImpl);
  if (!got.ok) return { name, configured: true, ok: false, items: [], error: feedProblem(got, httpProblem) };
  const { text } = got;
  const page = notCalendar(text);
  if (page) return { name, configured: true, ok: false, items: [], error: page };
  try {
    const items = parseIcsForToday(text, bounds, { source: name, kind });
    return { name, configured: true, ok: true, items, error: null };
  } catch {
    return { name, configured: true, ok: false, items: [], error: "Couldn't read the calendar file" };
  }
}
