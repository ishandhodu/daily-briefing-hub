import { groupFor, formatTime, wallTimeToInstant } from '../today.js';

const NAME = 'Todoist';
const BASE = 'https://api.todoist.com/api/v1/tasks/filter';

function toItem(task, bounds) {
  const due = task.due;
  if (!due) return null;
  // v1 may return an instant in `datetime`, or in `date` itself when the task has a time.
  const instant = due.datetime || (String(due.date).includes('T') ? due.date : null);
  // Zone-less values are floating: wall-clock time in Eastern, not the server's zone.
  const start = instant ? (wallTimeToInstant(instant) ?? new Date(instant)) : null;
  const timed = start && !Number.isNaN(start.getTime());
  const dateKey = String(due.date).slice(0, 10);
  const overdue = dateKey < bounds.dateKey;
  // An overdue task's old clock time would read as if it were due today.
  return {
    id: '',
    source: NAME,
    kind: 'task',
    title: task.content,
    start: timed ? start.toISOString() : null,
    end: null,
    allDay: !timed,
    overdue,
    group: groupFor(timed && !overdue ? start : null, !timed || overdue),
    time: timed && !overdue ? formatTime(start) : null,
  };
}

export async function fetchTodoist(token, bounds, fetchImpl = fetch) {
  if (!token) return { name: NAME, configured: false, ok: true, items: [], error: null };
  try {
    const items = [];
    let cursor = null;
    do {
      const params = new URLSearchParams({ query: 'today | overdue' });
      if (cursor) params.set('cursor', cursor);
      const res = await fetchImpl(`${BASE}?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { name: NAME, configured: true, ok: false, items: [], error: `HTTP ${res.status}` };
      const body = await res.json();
      for (const task of body.results || []) {
        const item = toItem(task, bounds);
        if (item) items.push(item);
      }
      cursor = body.next_cursor || null;
    } while (cursor);
    return { name: NAME, configured: true, ok: true, items, error: null };
  } catch (err) {
    return { name: NAME, configured: true, ok: false, items: [], error: 'Network error' };
  }
}
