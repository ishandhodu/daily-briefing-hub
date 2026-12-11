// Tasks due today or overdue from a person's own Google Tasks, through the Tasks API (read-only).
import { google, googleProblem } from '../google.js';

const API = 'https://tasks.googleapis.com/tasks/v1';
const MAX_LISTS = 10;

// Google Tasks keeps only a due date (stored as midnight UTC), never a time.
export function taskToItem(task, bounds, source) {
  const day = typeof task.due === 'string' ? task.due.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > bounds.dateKey) return null;
  if (task.status === 'completed' || task.deleted || task.hidden) return null;
  return {
    id: '',
    source,
    kind: 'task',
    title: String(task.title ?? '').trim() || '(untitled)',
    start: bounds.start.toISOString(),
    end: null,
    allDay: true,
    overdue: day < bounds.dateKey,
    group: 'anytime',
    time: null,
  };
}

export async function fetchGoogleTasks(env, refreshToken, bounds, fetchImpl = fetch, name = 'Google Tasks') {
  if (!refreshToken) return { name, configured: false, ok: true, items: [], error: null };
  try {
    const access = await google.accessToken(env, refreshToken, fetchImpl);
    const get = async (url) => {
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${access}` } });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return res.json();
    };
    const lists = ((await get(`${API}/users/@me/lists?maxResults=${MAX_LISTS}`)).items || []).slice(0, MAX_LISTS);
    // dueMax is exclusive and only the date counts, so "before tomorrow" means due today or earlier.
    const q = new URLSearchParams({ showCompleted: 'false', showHidden: 'false', maxResults: '100', dueMax: bounds.end.toISOString() });
    const perList = await Promise.all(lists.map((l) => get(`${API}/lists/${encodeURIComponent(l.id)}/tasks?${q}`).then((r) => r.items || []).catch(() => [])));
    const items = perList.flat().map((t) => taskToItem(t, bounds, name)).filter(Boolean)
      .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.title.localeCompare(b.title));
    return { name, configured: true, ok: true, items, error: null };
  } catch (err) {
    return { name, configured: true, ok: false, items: [], error: googleProblem(err, err.status) };
  }
}
