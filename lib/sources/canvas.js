import ical from 'node-ical';
import { parseIcsForToday, httpProblem, urlProblem, notCalendar } from './ics.js';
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

// Atom text is entity-escaped; decode it once before stripping any HTML inside.
const decode = (t) => String(t ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&amp;/g, '&');

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
};

// "OIM3690-01: Announcements Feed" or "Web Tech Announcements Feed" -> the course part.
export function courseFromFeedTitle(title) {
  const t = stripHtml(decode(title)).replace(/[\s:–-]*announcements?(\s+feed)?\s*$/i, '').trim();
  return t || null;
}

// The announcement links Canvas gives in each course's Announcements page ("RSS feed").
// Several can be listed in one variable, separated by commas, spaces or new lines.
export const feedUrls = (value) => String(value ?? '')
  .split(/[\s,]+/)
  .map((u) => u.trim().replace(/^webcal:\/\//i, 'https://'))
  .filter((u) => /^https:\/\/[^/\s]+\//i.test(u));

export function parseAnnouncementFeed(xml, feedUrl, bounds, since) {
  const origin = new URL(feedUrl).origin;
  const course = courseFromFeedTitle(tag(xml.replace(/<entry\b[\s\S]*$/i, ''), 'title'));
  const out = [];
  for (const [, entry] of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const when = tag(entry, 'published') || tag(entry, 'updated');
    const posted = new Date(when.trim());
    if (Number.isNaN(posted.getTime()) || posted < since) continue;
    const href = (entry.match(/<link\b[^>]*\bhref="([^"]+)"/i) || [])[1];
    const link = href ? decode(href) : '';
    out.push({
      title: stripHtml(decode(tag(entry, 'title'))) || '(untitled)',
      course,
      posted: posted.toISOString(),
      postedLabel: dayLabel(posted, bounds),
      excerpt: excerpt(decode(tag(entry, 'content'))),
      // Only link back to the same Canvas site the feed came from.
      url: link.startsWith(`${origin}/`) ? link : null,
    });
  }
  return out;
}

// Course announcements from the last week, newest first, read from each course's feed link.
export async function fetchCanvasAnnouncements(feeds, now = new Date(), fetchImpl = fetch) {
  const name = 'Canvas announcements';
  const urls = feedUrls(feeds);
  if (!urls.length) return { name, configured: false, ok: true, items: [], announcements: [], error: null };
  const bounds = todayBounds(now);
  const since = new Date(now.getTime() - ANNOUNCEMENT_DAYS * DAY_MS);
  const results = await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetchImpl(url, { headers: { Accept: 'application/atom+xml' } });
      if (!res.ok) return null;
      return parseAnnouncementFeed(await res.text(), url, bounds, since);
    } catch {
      return null;
    }
  }));
  const failed = results.filter((r) => r === null).length;
  const announcements = results.flatMap((r) => r || [])
    .sort((a, b) => (a.posted < b.posted ? 1 : -1))
    .slice(0, MAX_ANNOUNCEMENTS);
  return {
    name,
    configured: true,
    ok: failed === 0,
    items: [],
    announcements,
    error: failed ? `${failed} of ${urls.length} course feeds could not be read` : null,
  };
}
