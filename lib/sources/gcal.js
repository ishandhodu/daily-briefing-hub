// Today's events from a person's own Google Calendar, through the Calendar API (read-only).
import { groupFor, formatTime } from '../today.js';
import { google, googleProblem } from '../google.js';

const API = 'https://www.googleapis.com/calendar/v3';
const MAX_CALENDARS = 10;

// One API event as a brief item, or null if it isn't on today (or isn't worth showing).
export function eventToItem(ev, bounds, source) {
  if (ev.status === 'cancelled' || ev.eventType === 'workingLocation') return null;
  if ((ev.attendees || []).some((a) => a.self && a.responseStatus === 'declined')) return null;
  const title = typeof ev.summary === 'string' && ev.summary.trim() ? ev.summary.trim() : '(untitled)';
  const base = { id: '', source, kind: 'event', title, overdue: false };

  if (ev.start?.date) {
    // All-day: the end date is exclusive.
    const startKey = ev.start.date;
    const endKey = ev.end?.date > startKey ? ev.end.date : null;
    const today = endKey ? startKey <= bounds.dateKey && bounds.dateKey < endKey : startKey === bounds.dateKey;
    if (!today) return null;
    return { ...base, start: bounds.start.toISOString(), end: null, allDay: true, group: groupFor(null, true), time: null };
  }

  const start = new Date(ev.start?.dateTime);
  const end = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
  if (Number.isNaN(start.getTime())) return null;
  const last = end && !Number.isNaN(end.getTime()) ? end : start;
  const today = last.getTime() === start.getTime()
    ? start >= bounds.start && start < bounds.end
    : start < bounds.end && last > bounds.start;
  if (!today) return null;
  // A timed event that began before today has no meaningful start time today.
  const carriedOver = start < bounds.start;
  let time = null;
  if (!carriedOver) {
    time = formatTime(start);
    if (last.getTime() !== start.getTime()) time += ` – ${formatTime(last)}`;
  } else if (last < bounds.end) {
    time = `Until ${formatTime(last)}`;
  }
  return {
    ...base,
    start: start.toISOString(),
    end: last.getTime() === start.getTime() ? null : last.toISOString(),
    allDay: false,
    group: groupFor(carriedOver ? null : start, carriedOver),
    time,
  };
}

export async function fetchGoogleCalendar(env, refreshToken, bounds, fetchImpl = fetch, name = 'Google Calendar') {
  if (!refreshToken) return { name, configured: false, ok: true, items: [], error: null };
  const fail = (error) => ({ name, configured: true, ok: false, items: [], error });
  try {
    const access = await google.accessToken(env, refreshToken, fetchImpl);
    const get = async (url) => {
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${access}` } });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return res.json();
    };
    // The calendars the person has ticked in Google Calendar, primary first.
    const list = await get(`${API}/users/me/calendarList?minAccessRole=reader&fields=items(id,selected,primary)`);
    const calendars = (list.items || [])
      .filter((c) => c.selected || c.primary)
      .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)))
      .slice(0, MAX_CALENDARS);
    const window = new URLSearchParams({
      timeMin: bounds.start.toISOString(), timeMax: bounds.end.toISOString(),
      singleEvents: 'true', orderBy: 'startTime', maxResults: '50',
      fields: 'items(status,summary,start,end,eventType,attendees(self,responseStatus))',
    });
    const perCalendar = await Promise.all(calendars.map((c) =>
      get(`${API}/calendars/${encodeURIComponent(c.id)}/events?${window}`).then((r) => r.items || []).catch(() => [])));
    // The same meeting can sit on several calendars: keep one.
    const seen = new Set();
    const items = [];
    for (const ev of perCalendar.flat()) {
      const item = eventToItem(ev, bounds, name);
      if (!item) continue;
      const key = `${item.title}|${item.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    items.sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    return { name, configured: true, ok: true, items, error: null };
  } catch (err) {
    return fail(googleProblem(err, err.status));
  }
}
