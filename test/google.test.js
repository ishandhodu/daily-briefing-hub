import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeConnections } from '../lib/connections.js';
import { stateMatches } from '../lib/connect.js';
import { emailFromIdToken, GOOGLE_TOOLS } from '../lib/google.js';
import { eventToItem, fetchGoogleCalendar } from '../lib/sources/gcal.js';
import { fetchGmailApi, parseAddresses, cleanSnippet } from '../lib/sources/gmail-api.js';
import { gatherToday } from '../lib/gather.js';
import { taskToItem, fetchGoogleTasks } from '../lib/sources/gtasks.js';
import { todayBounds } from '../lib/today.js';
import { makeGoogleConnect } from '../api/google-connect.js';
import { makeConnectionsHandler } from '../api/connections.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

const SECRET = AUTH_ENV.BETTER_AUTH_SECRET;
const ENV = { BETTER_AUTH_URL: 'https://vex.example', BETTER_AUTH_SECRET: SECRET, GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec' };
const NOW = new Date('2026-12-05T15:00:00Z'); // 10:00 AM in New York
const BOUNDS = todayBounds(NOW);
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.y`;

let pg, conns, userId;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  userId = (await signedInCookie(auth, { email: 'g@example.com' })).user.id;
  conns = makeConnections(pg.pool, SECRET);
});
after(async () => { await pg.stop(); });

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = () => {};
  return res;
}
const call = async (handler, { method = 'GET', url = '/', cookie = '' } = {}) => {
  const res = fakeRes();
  await handler({ method, url, headers: { host: 'localhost:3000', cookie } }, res);
  return res;
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

// --- Connecting ---

test('google connect: start asks Google for read-only calendar access, offline, with a state cookie', async () => {
  const handler = makeGoogleConnect({ getUser: async () => ({ id: userId, email: 'g@example.com' }), getConnections: () => conns, env: ENV });
  const res = await call(handler, { url: '/api/google-connect?tool=gcal' });
  assert.equal(res.statusCode, 302);
  const to = new URL(res.headers.location);
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(to.searchParams.get('redirect_uri'), 'https://vex.example/api/google-connect');
  assert.equal(to.searchParams.get('scope'), `openid email ${GOOGLE_TOOLS.gcal}`);
  assert.equal(to.searchParams.get('access_type'), 'offline');
  assert.equal(to.searchParams.get('prompt'), 'consent');
  assert.equal(to.searchParams.get('login_hint'), 'g@example.com');
  const state = to.searchParams.get('state');
  assert.match(state, /^gcal\./);
  assert.ok(stateMatches({ headers: { cookie: res.headers['set-cookie'].split(';')[0] } }, 'gcal', state));
});

test('google connect: the callback saves the refresh token with the account email, only with the right state and permission', async (t) => {
  t.mock.method(console, 'error', () => {});
  let granted = GOOGLE_TOOLS.gmail;
  const posts = [];
  const fetchImpl = async (url, opts) => {
    posts.push(opts.body.toString());
    return json({ access_token: 'a', refresh_token: 'refresh-gmail', scope: `openid ${granted}`, id_token: idToken('me@gmail.example') });
  };
  const handler = makeGoogleConnect({ getUser: async () => ({ id: userId, email: 'g@example.com' }), getConnections: () => conns, env: ENV, fetchImpl });
  const start = await call(handler, { url: '/api/google-connect?tool=gmail' });
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = start.headers['set-cookie'].split(';')[0];

  let res = await call(handler, { url: `/api/google-connect?code=c&state=gmail.wrong`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=gmail');
  assert.equal(posts.length, 0);

  res = await call(handler, { url: `/api/google-connect?error=access_denied&state=${state}`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=gmail');

  // The person unticked the Gmail box on Google's screen.
  granted = 'email';
  res = await call(handler, { url: `/api/google-connect?code=c&state=${state}`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=gmail');
  assert.deepEqual(await conns.tokens(userId), {});

  granted = GOOGLE_TOOLS.gmail;
  res = await call(handler, { url: `/api/google-connect?code=c&state=${state}`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connected=gmail');
  assert.match(posts.at(-1), /redirect_uri=https%3A%2F%2Fvex.example%2Fapi%2Fgoogle-connect/);
  assert.match(posts.at(-1), /client_secret=gsec/);
  assert.deepEqual(await conns.tokens(userId), { gmail: 'refresh-gmail' });
  assert.equal((await conns.list(userId))[0].label, 'me@gmail.example');
  await conns.remove(userId, 'gmail');
});

test('google connect: unknown tool, no Google client, or signed out', async () => {
  const make = (env, user = { id: userId }) => makeGoogleConnect({ getUser: async () => user, getConnections: () => conns, env });
  let res = await call(make(ENV), { url: '/api/google-connect?tool=drive' });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=google');
  res = await call(make({ BETTER_AUTH_URL: 'https://vex.example' }), { url: '/api/google-connect?tool=gcal' });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=gcal');
  res = await call(make(ENV, null), { url: '/api/google-connect?tool=gcal' });
  assert.equal(res.headers.location, 'https://vex.example/');
});

test('connections: Google tools are listed, and Google is revoked only when the last Google tool goes', async () => {
  const revoked = [];
  const fetchImpl = async (url) => { revoked.push(url); return json({}); };
  const handler = makeConnectionsHandler({ getUser: async () => ({ id: userId, email: 'g@example.com' }), getConnections: () => conns, env: ENV, fetchImpl });
  await conns.save(userId, 'gcal', 'r-cal', 'me@gmail.example');
  await conns.save(userId, 'gmail', 'r-mail', 'me@gmail.example');
  let res = await call(handler);
  assert.equal(res.body.tools.gcal.connected, true);
  assert.equal(res.body.tools.gmail.available, true);
  assert.ok(!JSON.stringify(res.body).includes('r-cal'));

  res = await call(handler, { method: 'DELETE', url: '/api/connections?provider=gmail' });
  assert.equal(res.statusCode, 200);
  assert.equal(revoked.length, 0);
  res = await call(handler, { method: 'DELETE', url: '/api/connections?provider=gcal' });
  assert.equal(revoked.length, 1);
  assert.match(revoked[0], /^https:\/\/oauth2\.googleapis\.com\/revoke\?token=r-cal$/);
  assert.deepEqual(await conns.tokens(userId), {});
});

test('emailFromIdToken reads the email, or null', () => {
  assert.equal(emailFromIdToken(idToken('a@b.c')), 'a@b.c');
  assert.equal(emailFromIdToken('nonsense'), null);
  assert.equal(emailFromIdToken(undefined), null);
});

// --- Google Calendar ---

test('calendar: timed, all-day, carried-over, declined and cancelled events', () => {
  const at = (s) => ({ dateTime: s });
  const item = (ev) => eventToItem(ev, BOUNDS, 'Google Calendar');
  const meeting = item({ summary: 'Standup', start: at('2026-12-05T10:00:00-05:00'), end: at('2026-12-05T10:30:00-05:00') });
  assert.match(meeting.time, /^10:00\sAM – 10:30\sAM$/);
  assert.equal(meeting.group, 'morning');
  assert.equal(meeting.allDay, false);
  const allDay = item({ summary: 'Holiday', start: { date: '2026-12-05' }, end: { date: '2026-12-06' } });
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.group, 'anytime');
  assert.equal(item({ summary: 'Tomorrow', start: { date: '2026-12-06' }, end: { date: '2026-12-07' } }), null);
  assert.equal(item({ summary: 'Trip', start: { date: '2026-12-04' }, end: { date: '2026-12-07' } }).allDay, true);
  const overnight = item({ summary: 'Flight', start: at('2026-12-04T22:00:00-05:00'), end: at('2026-12-05T07:00:00-05:00') });
  assert.match(overnight.time, /^Until 7:00/);
  assert.equal(overnight.group, 'anytime');
  assert.equal(item({ summary: 'No', status: 'cancelled', start: at('2026-12-05T12:00:00-05:00') }), null);
  assert.equal(item({ summary: 'Nope', attendees: [{ self: true, responseStatus: 'declined' }], start: at('2026-12-05T12:00:00-05:00'), end: at('2026-12-05T13:00:00-05:00') }), null);
  assert.equal(item({ eventType: 'workingLocation', start: { date: '2026-12-05' } }), null);
  assert.equal(item({ start: at('2026-12-05T12:00:00-05:00'), end: at('2026-12-05T13:00:00-05:00') }).title, '(untitled)');
});

test('calendar: refreshes the pass, reads ticked calendars, drops duplicates', async () => {
  const urls = [];
  const fetchImpl = async (url, opts) => {
    urls.push(String(url));
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      assert.match(opts.body.toString(), /grant_type=refresh_token&?/);
      return json({ access_token: 'acc' });
    }
    assert.equal(opts.headers.Authorization, 'Bearer acc');
    if (url.includes('/calendarList')) return json({ items: [{ id: 'other', selected: true }, { id: 'me@x', primary: true }, { id: 'hidden', selected: false }] });
    const ev = { summary: 'Team sync', start: { dateTime: '2026-12-05T14:00:00-05:00' }, end: { dateTime: '2026-12-05T15:00:00-05:00' } };
    if (url.includes('/calendars/me%40x/')) return json({ items: [ev, { summary: 'Lunch', start: { dateTime: '2026-12-05T12:00:00-05:00' }, end: { dateTime: '2026-12-05T13:00:00-05:00' } }] });
    return json({ items: [ev] });
  };
  const r = await fetchGoogleCalendar(ENV, 'refresh', BOUNDS, fetchImpl);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.title), ['Lunch', 'Team sync']);
  assert.ok(!urls.some((u) => u.includes('hidden')));
  assert.ok(urls.find((u) => u.includes('/calendars/me%40x/')).includes('singleEvents=true'));
});

test('calendar: not connected, access ended, or refused', async () => {
  assert.deepEqual(await fetchGoogleCalendar(ENV, null, BOUNDS), { name: 'Google Calendar', configured: false, ok: true, items: [], error: null });
  let r = await fetchGoogleCalendar(ENV, 'old', BOUNDS, async () => json({ error: 'invalid_grant' }, 400));
  assert.equal(r.ok, false);
  assert.match(r.error, /Connect it again/);
  r = await fetchGoogleCalendar(ENV, 'r', BOUNDS, async (url) => (url.includes('oauth2') ? json({ access_token: 'a' }) : json({}, 403)));
  assert.match(r.error, /refused access/);
  r = await fetchGoogleCalendar(ENV, 'r', BOUNDS, async () => { throw new Error('offline'); });
  assert.equal(r.error, 'Network error');
});

// --- Gmail ---

test('gmail api: addresses and snippets', () => {
  assert.deepEqual(parseAddresses('"Doe, Jane" <Jane@X.com>, b@y.org'), [{ name: 'Doe, Jane', address: 'jane@x.com' }, { name: '', address: 'b@y.org' }]);
  assert.equal(cleanSnippet('Can&#39;t make it &amp; sorry'), "Can't make it & sorry");
  assert.equal(cleanSnippet('x'.repeat(300)).length, 200);
});

test('gmail api: reads the last day of inbox as emails, newest first, with tabs and accounts', async () => {
  const day = (h) => String(NOW.getTime() - h * 3600000);
  const msgs = {
    m1: { id: 'm1', internalDate: day(1), labelIds: ['INBOX', 'UNREAD'], snippet: 'Please reply by Friday',
      payload: { headers: [{ name: 'From', value: 'Prof Lee <lee@school.edu>' }, { name: 'Subject', value: 'Essay' }, { name: 'To', value: 'me@college.edu' }] } },
    m2: { id: 'm2', internalDate: day(3), labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'], snippet: 'Sale',
      payload: { headers: [{ name: 'From', value: 'shop@store.com' }, { name: 'Subject', value: '' }, { name: 'To', value: 'me@gmail.com' }] } },
    m3: { id: 'm3', internalDate: day(30), labelIds: ['INBOX'], snippet: 'old', payload: { headers: [] } },
  };
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (url.includes('oauth2')) return json({ access_token: 'acc' });
    if (url.includes('/messages?')) return json({ messages: [{ id: 'm2' }, { id: 'm1' }, { id: 'm3' }] });
    return json(msgs[url.match(/messages\/(\w+)\?/)[1]]);
  };
  const r = await fetchGmailApi(ENV, 'refresh', BOUNDS, NOW, fetchImpl);
  assert.equal(r.ok, true);
  assert.deepEqual(r.emails.map((e) => [e.from, e.subject, e.category, e.account, e.unread]), [
    ['Prof Lee', 'Essay', 'primary', 'outlook', true],
    ['shop@store.com', '(no subject)', 'promotions', 'gmail', false],
  ]);
  assert.equal(r.emails[0].snippet, 'Please reply by Friday');
  assert.ok(urls.find((u) => u.includes('/messages?')).includes('q=in%3Ainbox+newer_than%3A1d'));
  assert.ok(urls.filter((u) => u.includes('/messages/')).every((u) => u.includes('format=metadata')));
});

test('gmail api: not connected, or access ended', async () => {
  assert.equal((await fetchGmailApi(ENV, null, BOUNDS, NOW)).configured, false);
  const r = await fetchGmailApi(ENV, 'old', BOUNDS, NOW, async () => json({ error: 'invalid_grant' }, 400));
  assert.equal(r.ok, false);
  assert.match(r.error, /Connect it again/);
});

test('gather: a connected Google account is used instead of the calendar link and app password', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (url.includes('oauth2')) return json({ access_token: 'acc' });
    if (url.includes('/calendarList')) return json({ items: [{ id: 'p', primary: true }] });
    if (url.includes('/calendars/')) return json({ items: [{ summary: 'Mine', start: { dateTime: '2026-12-05T14:00:00-05:00' }, end: { dateTime: '2026-12-05T15:00:00-05:00' } }] });
    if (url.includes('/messages')) return json({ messages: [] });
    return json({});
  };
  let imap = false;
  const r = await gatherToday({ ...ENV, GCAL_REFRESH_TOKEN: 'c', GMAIL_REFRESH_TOKEN: 'm', GCAL_PERSONAL_ICS_URL: 'https://gp.example/a.ics', GMAIL_USER: 'u', GMAIL_APP_PASSWORD: 'p' },
    NOW, fetchImpl, 8000, () => { imap = true; throw new Error('no'); });
  assert.equal(imap, false);
  assert.ok(!urls.some((u) => u.includes('gp.example')));
  assert.deepEqual(r.items.map((i) => [i.id, i.title, i.source]), [['gp1', 'Mine', 'Google (personal)']]);
  assert.deepEqual(r.sources.find((s) => s.name === 'Gmail'), { name: 'Gmail', configured: true, ok: true, error: null });
});

// --- Google Tasks ---

test('google tasks: due today or overdue, not done; dates only', () => {
  const item = (t) => taskToItem(t, BOUNDS, 'Google Tasks');
  assert.deepEqual([item({ title: 'Essay', due: '2026-12-05T00:00:00.000Z' }).overdue, item({ title: 'Old', due: '2026-12-01T00:00:00.000Z' }).overdue], [false, true]);
  assert.equal(item({ title: 'Later', due: '2026-12-06T00:00:00.000Z' }), null);
  assert.equal(item({ title: 'No date' }), null);
  assert.equal(item({ title: 'Done', due: '2026-12-05T00:00:00.000Z', status: 'completed' }), null);
  assert.deepEqual(Object.keys(item({ title: 'x', due: '2026-12-05T00:00:00.000Z' })).sort(), ['allDay', 'end', 'group', 'id', 'kind', 'overdue', 'source', 'start', 'time', 'title']);
});

test('google tasks: reads every list, overdue first, and the connect flow asks for read-only tasks', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (url.includes('oauth2')) return json({ access_token: 'acc' });
    if (url.includes('/users/@me/lists')) return json({ items: [{ id: 'a' }, { id: 'b' }] });
    if (url.includes('/lists/a/')) return json({ items: [{ title: 'Read ch. 4', due: '2026-12-05T00:00:00.000Z' }] });
    return json({ items: [{ title: 'Late lab', due: '2026-12-02T00:00:00.000Z' }, { title: 'Next week', due: '2026-12-09T00:00:00.000Z' }] });
  };
  const r = await fetchGoogleTasks(ENV, 'refresh', BOUNDS, fetchImpl);
  assert.deepEqual(r.items.map((i) => [i.title, i.overdue, i.kind]), [['Late lab', true, 'task'], ['Read ch. 4', false, 'task']]);
  assert.ok(urls.some((u) => u.includes('showCompleted=false')));
  assert.equal((await fetchGoogleTasks(ENV, null, BOUNDS)).configured, false);
  assert.match((await fetchGoogleTasks(ENV, 'old', BOUNDS, async () => json({ error: 'invalid_grant' }, 400))).error, /Connect it again/);

  const handler = makeGoogleConnect({ getUser: async () => ({ id: userId, email: 'g@example.com' }), getConnections: () => conns, env: ENV });
  const res = await call(handler, { url: '/api/google-connect?tool=gtasks' });
  assert.equal(new URL(res.headers.location).searchParams.get('scope'), 'openid email https://www.googleapis.com/auth/tasks.readonly');
});
