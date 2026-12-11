import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeConnections } from '../lib/connections.js';
import { stateMatches } from '../lib/connect.js';
import { CALENDAR_SCOPE } from '../lib/microsoft.js';
import { fetchOutlookCalendar, graphToEvent } from '../lib/sources/outlook.js';
import { gatherToday } from '../lib/gather.js';
import { buildBrief, sourceEnv } from '../api/briefing.js';
import { todayBounds } from '../lib/today.js';
import { makeOutlookConnect } from '../api/outlook-connect.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

const ENV = { BETTER_AUTH_URL: 'https://vex.example', BETTER_AUTH_SECRET: AUTH_ENV.BETTER_AUTH_SECRET, MS_CLIENT_ID: 'msid', MS_CLIENT_SECRET: 'mssec' };
const NOW = new Date('2026-12-05T15:00:00Z');
const BOUNDS = todayBounds(NOW);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const idToken = (c) => `x.${Buffer.from(JSON.stringify(c)).toString('base64url')}.y`;

let pg, conns, userId;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  userId = (await signedInCookie(auth, { email: 'o@example.com' })).user.id;
  conns = makeConnections(pg.pool, AUTH_ENV.BETTER_AUTH_SECRET);
});
after(async () => { await pg.stop(); });

const call = async (handler, url, cookie = '') => {
  const res = { statusCode: 200, headers: {} };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = () => {};
  await handler({ method: 'GET', url, headers: { host: 'localhost:3000', cookie } }, res);
  return res;
};

test('outlook connect: start asks Microsoft (any account type) for read-only calendar access', async () => {
  const res = await call(makeOutlookConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: ENV }), '/api/outlook-connect');
  const to = new URL(res.headers.location);
  assert.equal(to.origin + to.pathname, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.equal(to.searchParams.get('scope'), `openid email offline_access ${CALENDAR_SCOPE}`);
  assert.equal(to.searchParams.get('redirect_uri'), 'https://vex.example/api/outlook-connect');
  assert.ok(stateMatches({ headers: { cookie: res.headers['set-cookie'].split(';')[0] } }, 'outlook', to.searchParams.get('state')));
});

test('outlook connect: saves the refresh token only with the right state and the calendar permission', async (t) => {
  t.mock.method(console, 'error', () => {});
  let scope = `${CALENDAR_SCOPE} openid email`;
  const fetchImpl = async () => json({ access_token: 'a', refresh_token: 'ms-refresh', scope, id_token: idToken({ preferred_username: 'sam@outlook.com' }) });
  const handler = makeOutlookConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: ENV, fetchImpl });
  const start = await call(handler, '/api/outlook-connect');
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = start.headers['set-cookie'].split(';')[0];

  assert.equal((await call(handler, '/api/outlook-connect?code=c&state=nope', cookie)).headers.location, 'https://vex.example/?connect_error=outlook');
  scope = 'openid email';
  assert.equal((await call(handler, `/api/outlook-connect?code=c&state=${state}`, cookie)).headers.location, 'https://vex.example/?connect_error=outlook');
  assert.deepEqual(await conns.tokens(userId), {});
  scope = `${CALENDAR_SCOPE} openid email`;
  assert.equal((await call(handler, `/api/outlook-connect?code=c&state=${state}`, cookie)).headers.location, 'https://vex.example/?connected=outlook');
  assert.deepEqual(await conns.tokens(userId), { outlook: 'ms-refresh' });
  assert.equal((await conns.list(userId))[0].label, 'sam@outlook.com');
});

test('outlook: Graph events become brief items, read in New York time; declined and cancelled are dropped', () => {
  const item = (ev) => graphToEvent(ev);
  const timed = item({ subject: 'Lab', start: { dateTime: '2026-12-05T13:00:00.0000000' }, end: { dateTime: '2026-12-05T14:30:00.0000000' } });
  assert.equal(timed.start.dateTime, '2026-12-05T18:00:00.000Z');
  const allDay = item({ subject: 'Break', isAllDay: true, start: { dateTime: '2026-12-05T00:00:00.0000000' }, end: { dateTime: '2026-12-06T00:00:00.0000000' } });
  assert.deepEqual([allDay.start, allDay.end], [{ date: '2026-12-05' }, { date: '2026-12-06' }]);
  assert.equal(item({ subject: 'x', isCancelled: true, start: {}, end: {} }).status, 'cancelled');
  assert.equal(item({ subject: 'x', responseStatus: { response: 'declined' }, start: {}, end: {} }).attendees[0].responseStatus, 'declined');
});

test('outlook: reads today from Graph and hands back a rotated refresh token', async () => {
  const urls = [];
  const fetchImpl = async (url, opts) => {
    urls.push([String(url), opts?.headers]);
    if (url.includes('login.microsoftonline.com')) return json({ access_token: 'acc', refresh_token: 'rotated' });
    return json({ value: [
      { subject: 'Seminar', start: { dateTime: '2026-12-05T14:00:00.0000000' }, end: { dateTime: '2026-12-05T15:00:00.0000000' } },
      { subject: 'Skipped', isCancelled: true, start: { dateTime: '2026-12-05T16:00:00.0000000' }, end: { dateTime: '2026-12-05T17:00:00.0000000' } },
    ] });
  };
  const r = await fetchOutlookCalendar(ENV, 'old', BOUNDS, fetchImpl);
  assert.deepEqual([r.ok, r.items.map((i) => i.title), r.refreshed], [true, ['Seminar'], 'rotated']);
  const graph = urls.find(([u]) => u.includes('graph.microsoft.com'));
  assert.equal(graph[1].Prefer, 'outlook.timezone="America/New_York"');
  assert.equal(graph[1].Authorization, 'Bearer acc');

  const expired = await fetchOutlookCalendar(ENV, 'old', BOUNDS, async () => json({ error: 'invalid_grant' }, 400));
  assert.match(expired.error, /Connect it again/);
});

test('outlook: a connected Outlook replaces the calendar link, and the rotated token is saved', async () => {
  assert.deepEqual(sourceEnv({ ...ENV, OPENROUTER_API_KEY: 'k' }, { email: 'p@x.org' }, { outlook: 'r' }),
    { OPENROUTER_API_KEY: 'k', MS_CLIENT_ID: 'msid', MS_CLIENT_SECRET: 'mssec', OUTLOOK_REFRESH_TOKEN: 'r' });
  const fetchImpl = async (url) => (url.includes('login.') ? json({ access_token: 'a', refresh_token: 'new' }) : json({ value: [] }));
  const g = await gatherToday({ ...ENV, OUTLOOK_REFRESH_TOKEN: 'r', OUTLOOK_ICS_URL: 'https://ol.example/a.ics' }, NOW, fetchImpl);
  assert.deepEqual(g.refreshed, { outlook: 'new' });
  assert.deepEqual(g.sources.find((s) => s.name === 'Outlook'), { name: 'Outlook', configured: true, ok: true, error: null });

  const saved = [];
  await buildBrief({
    user: { id: userId, email: 'p@x.org' }, question: 'q', when: NOW, env: ENV, tokens: { outlook: 'r' },
    store: { getBrief: async () => null, putBrief: async () => {}, claimModelCall: async () => 1 },
    gather: async () => ({ items: [], emails: [], sources: [], refreshed: { outlook: 'new' } }), ask: async () => '',
    saveToken: async (p, t) => { saved.push([p, t]); },
  });
  assert.deepEqual(saved, [['outlook', 'new']]);
  await conns.updateToken(userId, 'outlook', 'newer');
  assert.deepEqual(await conns.tokens(userId), { outlook: 'newer' });
  assert.equal((await conns.list(userId))[0].label, 'sam@outlook.com', 'the label is kept');
});
