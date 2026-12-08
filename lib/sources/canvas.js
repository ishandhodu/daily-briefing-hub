import ical from 'node-ical';
import { parseIcsForToday, httpProblem, urlProblem, notCalendar } from './ics.js';
import { todayBounds, formatTime } from '../today.js';

// How far ahead the School section looks.
export const SCHOOL_DAYS = 14;
const MAX_ASSIGNMENTS = 40;
const DAY_MS = 24 * 60 * 60 * 1000;

// Canvas writes "Case memo [OIM3690-01]"; split the course code off the end.
export function splitCourse(summary) {
  const text = String(summary ?? '').trim() || '(untitled)';
  const m = text.match(/^(.*?)\s*\[([^\]]+)\]\s*$/);
  return m && m[1] ? { title: m[1], course: m[2].trim() } : { title: text, course: null };
}

// Whole days between the local day of `date` and today (0 = today, 1 = tomorrow, -1 = yesterday).
const dayOffset = (date, bounds) => Math.round((todayBounds(date).start - bounds.start) / DAY_MS);

const weekday = (date) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(date);

export function dayLabel(date, bounds, { time = true } = {}) {
  const off = dayOffset(date, bounds);
  const day = off === 0 ? 'Today' : off === 1 ? 'Tomorrow' : off === -1 ? 'Yesterday' : weekday(date);
  return time ? `${day}, ${formatTime(date)}` : day;
}

const dateOnlyKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Every assignment due from the start of today through the next SCHOOL_DAYS days, soonest first.
export function parseUpcoming(icsText, bounds, days = SCHOOL_DAYS) {
  const parsed = ical.sync.parseICS(icsText);
  const until = new Date(bounds.start.getTime() + days * DAY_MS);
  const untilKey = todayBounds(until).dateKey;
  const out = [];
  for (const ev of Object.values(parsed)) {
    if (ev.type !== 'VEVENT' || !ev.start || ev.rrule) continue;
    if (String(ev.status || '').toUpperCase() === 'CANCELLED') continue;
    const allDay = ev.datetype === 'date' || Boolean(ev.start.dateOnly);
    let due;
    if (allDay) {
      const key = dateOnlyKey(ev.start);
      if (key < bounds.dateKey || key >= untilKey) continue;
      const [y, m, d] = key.split('-').map(Number);
      // Noon UTC lands on the same calendar day in New York, so the label reads right.
      due = new Date(Date.UTC(y, m - 1, d, 12));
    } else {
      if (ev.start < bounds.start || ev.start >= until) continue;
      due = ev.start;
    }
    const { title, course } = splitCourse(ev.summary?.val ?? ev.summary);
    out.push({ title, course, due: due.toISOString(), dueLabel: dayLabel(due, bounds, { time: !allDay }), allDay });
  }
  return out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)).slice(0, MAX_ASSIGNMENTS);
}

// One fetch of the Canvas calendar feed gives both today's items and the two-week list.
export async function fetchCanvas(url, bounds, fetchImpl = fetch) {
  const name = 'Canvas';
  if (!url) return { name, configured: false, ok: true, items: [], upcoming: [], error: null };
  const fail = (error) => ({ name, configured: true, ok: false, items: [], upcoming: [], error });
  const bad = urlProblem(url);
  if (bad) return fail(bad);
  // Canvas: Calendar -> Calendar Feed gives https://<school>.instructure.com/feeds/calendars/user_<key>.ics
  if (!/\/feeds\/calendars\//i.test(url)) return fail("This isn't the Canvas calendar feed link. In Canvas open Calendar, then Calendar Feed, and copy that link");
  let text;
  try {
    const res = await fetchImpl(url.trim().replace(/^webcal:\/\//i, 'https://'));
    if (!res.ok) return fail(httpProblem(res.status));
    text = await res.text();
  } catch {
    return fail('Network error');
  }
  const page = notCalendar(text);
  if (page) return fail(page);
  try {
    return {
      name,
      configured: true,
      ok: true,
      items: parseIcsForToday(text, bounds, { source: name, kind: 'assignment' }),
      upcoming: parseUpcoming(text, bounds),
      error: null,
    };
  } catch {
    return { name, configured: true, ok: false, items: [], upcoming: [], error: "Couldn't read the calendar file" };
  }
}
