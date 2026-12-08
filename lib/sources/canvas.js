import ical from 'node-ical';
import { parseIcsForToday } from './ics.js';
import { todayBounds, formatTime } from '../today.js';

// How far ahead the School section looks, and how far back for announcements.
export const SCHOOL_DAYS = 14;
export const ANNOUNCEMENT_DAYS = 7;
const MAX_ASSIGNMENTS = 40;
const MAX_ANNOUNCEMENTS = 15;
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
  let text;
  try {
    const res = await fetchImpl(url.replace(/^webcal:\/\//i, 'https://'));
    if (!res.ok) return { name, configured: true, ok: false, items: [], upcoming: [], error: `HTTP ${res.status}` };
    text = await res.text();
  } catch {
    return { name, configured: true, ok: false, items: [], upcoming: [], error: 'Network error' };
  }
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

const stripHtml = (html) => String(html ?? '')
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ')
  .trim();

const excerpt = (html, n = 160) => {
  const t = stripHtml(html);
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

// The Canvas host comes from the calendar feed URL, so only an access token is needed.
export function canvasBase(icsUrl) {
  try {
    const u = new URL(String(icsUrl).replace(/^webcal:\/\//i, 'https://'));
    return u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

// Course announcements from the last week, newest first. Read-only Canvas API calls.
export async function fetchCanvasAnnouncements(token, icsUrl, now = new Date(), fetchImpl = fetch) {
  const name = 'Canvas announcements';
  const base = canvasBase(icsUrl);
  if (!token || !base) return { name, configured: false, ok: true, items: [], announcements: [], error: null };
  const fail = (error) => ({ name, configured: true, ok: false, items: [], announcements: [], error });
  const get = async (path) => {
    const res = await fetchImpl(`${base}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!res.ok) throw Object.assign(new Error('http'), { status: res.status });
    return res.json();
  };
  try {
    const courses = await get('/api/v1/courses?enrollment_state=active&per_page=50');
    const byCode = new Map((Array.isArray(courses) ? courses : [])
      .filter((c) => c && c.id && !c.access_restricted_by_date)
      .map((c) => [`course_${c.id}`, c.course_code || c.name || 'Course']));
    if (!byCode.size) return { name, configured: true, ok: true, items: [], announcements: [], error: null };

    const bounds = todayBounds(now);
    const since = new Date(now.getTime() - ANNOUNCEMENT_DAYS * DAY_MS).toISOString().slice(0, 10);
    const until = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
    const qs = [...byCode.keys()].map((c) => `context_codes[]=${encodeURIComponent(c)}`).join('&');
    const list = await get(`/api/v1/announcements?${qs}&start_date=${since}&end_date=${until}&per_page=${MAX_ANNOUNCEMENTS}`);
    const announcements = (Array.isArray(list) ? list : [])
      .filter((a) => a && a.title && a.posted_at)
      .map((a) => {
        const posted = new Date(a.posted_at);
        const url = typeof a.html_url === 'string' && a.html_url.startsWith(`${base}/`) ? a.html_url : null;
        return {
          title: String(a.title),
          course: byCode.get(a.context_code) || null,
          posted: posted.toISOString(),
          postedLabel: dayLabel(posted, bounds),
          excerpt: excerpt(a.message),
          url,
        };
      })
      .sort((a, b) => (a.posted < b.posted ? 1 : -1))
      .slice(0, MAX_ANNOUNCEMENTS);
    return { name, configured: true, ok: true, items: [], announcements, error: null };
  } catch (err) {
    if (err.status === 401) return fail('Token rejected');
    if (err.status) return fail(`HTTP ${err.status}`);
    return fail('Network error');
  }
}
