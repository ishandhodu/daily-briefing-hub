import { todayBounds } from './today.js';
import { fetchTodoist } from './sources/todoist.js';
import { fetchTrello } from './sources/trello.js';
import { fetchIcsSource } from './sources/ics.js';

function withTimeout(promise, ms, name) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ name, configured: true, ok: false, items: [], error: 'Timed out' }),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function gatherToday(env, now = new Date(), fetchImpl = fetch, timeoutMs = 8000) {
  const bounds = todayBounds(now);
  const ics = (name, url, kind) => fetchIcsSource({ name, url, kind }, bounds, fetchImpl);
  const specs = [
    ['Todoist', 'td', () => fetchTodoist(env.TODOIST_TOKEN, bounds, fetchImpl)],
    ['Trello', 'tr', () => fetchTrello(env.TRELLO_KEY, env.TRELLO_TOKEN, bounds, fetchImpl)],
    ['Canvas', 'cv', () => ics('Canvas', env.CANVAS_ICS_URL, 'assignment')],
    ['Google (personal)', 'gp', () => ics('Google (personal)', env.GCAL_PERSONAL_ICS_URL, 'event')],
    ['Google (business)', 'gb', () => ics('Google (business)', env.GCAL_BUSINESS_ICS_URL, 'event')],
    ['Outlook', 'ol', () => ics('Outlook', env.OUTLOOK_ICS_URL, 'event')],
  ];

  const results = await Promise.all(
    specs.map(([name, , run]) => withTimeout(
      Promise.resolve().then(run).catch(() => ({ name, configured: true, ok: false, items: [], error: 'Network error' })),
      timeoutMs,
      name,
    )),
  );

  const items = [];
  const sources = results.map((r, i) => {
    const prefix = specs[i][1];
    r.items.forEach((item, n) => items.push({ ...item, id: `${prefix}${n + 1}` }));
    return { name: r.name, configured: r.configured, ok: r.ok, error: r.error };
  });
  return { items, sources };
}
