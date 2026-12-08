import { todayBounds } from './today.js';
import { fetchTodoist } from './sources/todoist.js';
import { fetchTrello } from './sources/trello.js';
import { fetchIcsSource } from './sources/ics.js';
import { fetchGmail, defaultClient } from './sources/gmail.js';
import { fetchCanvas, fetchCanvasAnnouncements } from './sources/canvas.js';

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

export async function gatherToday(env, now = new Date(), fetchImpl = fetch, timeoutMs = 8000, createImapClient = defaultClient) {
  const bounds = todayBounds(now);
  const ics = (name, url, kind) => fetchIcsSource({ name, url, kind }, bounds, fetchImpl);
  const specs = [
    ['Todoist', 'td', () => fetchTodoist(env.TODOIST_TOKEN, bounds, fetchImpl)],
    ['Trello', 'tr', () => fetchTrello(env.TRELLO_KEY, env.TRELLO_TOKEN, bounds, fetchImpl)],
    ['Canvas', 'cv', () => fetchCanvas(env.CANVAS_ICS_URL, bounds, fetchImpl)],
    ['Canvas announcements', 'ca', () => fetchCanvasAnnouncements(env.CANVAS_TOKEN, env.CANVAS_ICS_URL, now, fetchImpl)],
    ['Google (personal)', 'gp', () => ics('Google (personal)', env.GCAL_PERSONAL_ICS_URL, 'event')],
    ['Google (business)', 'gb', () => ics('Google (business)', env.GCAL_BUSINESS_ICS_URL, 'event')],
    ['Outlook', 'ol', () => ics('Outlook', env.OUTLOOK_ICS_URL, 'event')],
    ['Gmail', 'em', () => fetchGmail(env.GMAIL_USER, env.GMAIL_APP_PASSWORD, bounds, now, createImapClient), 1.5],
  ];

  const results = await Promise.all(
    // Mail needs a login and several round trips, so it gets a little longer.
    specs.map(([name, , run, slack = 1]) => withTimeout(
      Promise.resolve().then(run).catch(() => ({ name, configured: true, ok: false, items: [], error: 'Network error' })),
      timeoutMs * slack,
      name,
    )),
  );

  const items = [];
  const emails = [];
  // The School section: every Canvas assignment for the next two weeks, plus recent announcements.
  const school = { assignments: [], announcements: [] };
  const sources = results.map((r, i) => {
    const prefix = specs[i][1];
    r.items.forEach((item, n) => items.push({ ...item, id: `${prefix}${n + 1}` }));
    (r.emails || []).forEach((email, n) => emails.push({ ...email, id: `${prefix}${n + 1}` }));
    if (r.upcoming) school.assignments.push(...r.upcoming);
    if (r.announcements) school.announcements.push(...r.announcements);
    return { name: r.name, configured: r.configured, ok: r.ok, error: r.error };
  });
  return { items, emails, sources, school };
}
