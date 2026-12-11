import { todayBounds } from './today.js';
import { fetchTodoist } from './sources/todoist.js';
import { fetchTrello } from './sources/trello.js';
import { fetchIcsSource } from './sources/ics.js';
import { fetchGmail, defaultClient } from './sources/gmail.js';
import { fetchCanvas } from './sources/canvas.js';
import { fetchGoogleCalendar } from './sources/gcal.js';
import { fetchGmailApi } from './sources/gmail-api.js';
import { fetchOutlookCalendar } from './sources/outlook.js';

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
    ['Trello', 'tr', () => fetchTrello(env.TRELLO_KEY, env.TRELLO_TOKEN, bounds, fetchImpl, { board: env.TRELLO_PROJECT_BOARD, list: env.TRELLO_PROJECT_LIST })],
    ['Canvas', 'cv', () => fetchCanvas(env.CANVAS_ICS_URL, bounds, fetchImpl)],
    // A connected Google account wins over the owner's calendar link and Gmail app password.
    ['Google (personal)', 'gp', () => (env.GCAL_REFRESH_TOKEN
      ? fetchGoogleCalendar(env, env.GCAL_REFRESH_TOKEN, bounds, fetchImpl, 'Google (personal)')
      : ics('Google (personal)', env.GCAL_PERSONAL_ICS_URL, 'event'))],
    ['Google (business)', 'gb', () => ics('Google (business)', env.GCAL_BUSINESS_ICS_URL, 'event')],
    ['Outlook', 'ol', () => (env.OUTLOOK_REFRESH_TOKEN
      ? fetchOutlookCalendar(env, env.OUTLOOK_REFRESH_TOKEN, bounds, fetchImpl, 'Outlook')
      : ics('Outlook', env.OUTLOOK_ICS_URL, 'event'))],
    ['Gmail', 'em', () => (env.GMAIL_REFRESH_TOKEN
      ? fetchGmailApi(env, env.GMAIL_REFRESH_TOKEN, bounds, now, fetchImpl)
      : fetchGmail(env.GMAIL_USER, env.GMAIL_APP_PASSWORD, bounds, now, createImapClient)), 1.5],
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
  // The School section: every Canvas assignment for the next two weeks.
  const school = { assignments: [] };
  // "Projects in progress": the open cards in one Trello list, or null when Trello is off.
  let projects = null;
  // New access keys a service handed out while reading (Microsoft rotates them), for the caller to save.
  const refreshed = {};
  const sources = results.map((r, i) => {
    const prefix = specs[i][1];
    r.items.forEach((item, n) => items.push({ ...item, id: `${prefix}${n + 1}` }));
    (r.emails || []).forEach((email, n) => emails.push({ ...email, id: `${prefix}${n + 1}` }));
    if (r.upcoming) school.assignments.push(...r.upcoming);
    if (r.projects) projects = r.projects;
    if (r.refreshed && specs[i][1] === 'ol') refreshed.outlook = r.refreshed;
    return { name: r.name, configured: r.configured, ok: r.ok, error: r.error };
  });
  // Say in the logs which source failed and why; the reasons never contain keys or links.
  for (const s of sources) if (s.configured && !s.ok) console.warn(`source failed: ${s.name}: ${s.error}`);
  return { items, emails, sources, school, projects, refreshed };
}
