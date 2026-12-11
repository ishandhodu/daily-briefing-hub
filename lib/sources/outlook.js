// Today's events from a person's own Outlook calendar, through Microsoft Graph (read-only).
import { TZ, wallTimeToInstant } from '../today.js';
import { microsoft } from '../microsoft.js';
import { eventToItem } from './gcal.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';

// Graph's event, read in TZ, in the shape eventToItem (Google Calendar) understands.
export function graphToEvent(ev) {
  const start = String(ev.start?.dateTime ?? '');
  const end = String(ev.end?.dateTime ?? '');
  const when = ev.isAllDay
    ? { start: { date: start.slice(0, 10) }, end: { date: end.slice(0, 10) } }
    : { start: { dateTime: wallTimeToInstant(start, TZ)?.toISOString() }, end: { dateTime: wallTimeToInstant(end, TZ)?.toISOString() } };
  return {
    summary: ev.subject,
    status: ev.isCancelled ? 'cancelled' : 'confirmed',
    attendees: ev.responseStatus?.response === 'declined' ? [{ self: true, responseStatus: 'declined' }] : [],
    ...when,
  };
}

const problem = (err) => {
  if (err?.code === 'EXPIRED') return 'Outlook access ended. Connect it again on your profile';
  if (err?.status === 401 || err?.status === 403) return 'Outlook refused access. Connect it again on your profile';
  if (err?.status) return `HTTP ${err.status}`;
  return 'Network error';
};

// refreshed: Microsoft's new refresh token, for the caller to save (or null).
export async function fetchOutlookCalendar(env, refreshToken, bounds, fetchImpl = fetch, name = 'Outlook') {
  if (!refreshToken) return { name, configured: false, ok: true, items: [], error: null };
  let refreshed = null;
  try {
    const pass = await microsoft.accessToken(env, refreshToken, fetchImpl);
    if (pass.refreshToken && pass.refreshToken !== refreshToken) refreshed = pass.refreshToken;
    const q = new URLSearchParams({
      startDateTime: bounds.start.toISOString(), endDateTime: bounds.end.toISOString(),
      $select: 'subject,start,end,isAllDay,isCancelled,responseStatus', $orderby: 'start/dateTime', $top: '50',
    });
    const res = await fetchImpl(`${GRAPH}/me/calendarView?${q}`, {
      headers: { Authorization: `Bearer ${pass.accessToken}`, Prefer: `outlook.timezone="${TZ}"` },
    });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const body = await res.json();
    const items = (body.value || []).map((ev) => eventToItem(graphToEvent(ev), bounds, name)).filter(Boolean);
    items.sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    return { name, configured: true, ok: true, items, error: null, refreshed };
  } catch (err) {
    return { name, configured: true, ok: false, items: [], error: problem(err), refreshed };
  }
}
