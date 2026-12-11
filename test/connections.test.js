import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeConnections, seal, unseal } from '../lib/connections.js';
import { stateMatches } from '../lib/connect.js';
import { makeTodoistConnect } from '../api/todoist-connect.js';
import { makeTrelloConnect } from '../api/trello-connect.js';
import { makeConnectionsHandler } from '../api/connections.js';
import { sourceEnv } from '../api/briefing.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

const SECRET = AUTH_ENV.BETTER_AUTH_SECRET;
const ENV = {
  BETTER_AUTH_URL: 'https://vex.example', BETTER_AUTH_SECRET: SECRET,
  TODOIST_CLIENT_ID: 'td-id', TODOIST_CLIENT_SECRET: 'td-secret', TRELLO_KEY: 'trello-key',
};

let pg, conns, userId;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  userId = (await signedInCookie(auth, { email: 'c@example.com' })).user.id;
  conns = makeConnections(pg.pool, SECRET);
});
after(async () => { await pg.stop(); });

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: undefined, ended: false };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.ended = true; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = () => { res.ended = true; };
  return res;
}
const call = async (handler, { method = 'GET', url = '/', cookie = '', body } = {}) => {
  const res = fakeRes();
  await handler({ method, url, body, headers: { host: 'localhost:3000', cookie } }, res);
  return res;
};
const cookieFrom = (res) => res.headers['set-cookie'].split(';')[0];

test('tokens are sealed: unreadable without the secret, and a changed secret is refused', () => {
  const box = seal('tok-123', SECRET);
  assert.ok(!box.includes('tok-123'));
  assert.equal(unseal(box, SECRET), 'tok-123');
  assert.throws(() => unseal(box, 'a-different-secret-entirely-0000'));
});

test('connections: save, list without tokens, read tokens, remove', async () => {
  await conns.save(userId, 'todoist', 'td-token', 'c@example.com');
  const { rows } = await pg.pool.query('select token from vex_connection where user_id = $1', [userId]);
  assert.ok(!rows[0].token.includes('td-token'));
  const list = await conns.list(userId);
  assert.deepEqual(list.map((c) => [c.provider, c.label]), [['todoist', 'c@example.com']]);
  assert.ok(!JSON.stringify(list).includes('td-token'));
  assert.deepEqual(await conns.tokens(userId), { todoist: 'td-token' });
  assert.equal(await conns.remove(userId, 'todoist'), 'td-token');
  assert.deepEqual(await conns.tokens(userId), {});
  assert.equal(await conns.remove(userId, 'todoist'), null);
});

test('todoist: start sends the person to Todoist with a state, and remembers it in a cookie', async () => {
  const handler = makeTodoistConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: ENV });
  const res = await call(handler, { url: '/api/todoist-connect' });
  assert.equal(res.statusCode, 302);
  const to = new URL(res.headers.location);
  assert.equal(to.origin + to.pathname, 'https://app.todoist.com/oauth/authorize');
  assert.equal(to.searchParams.get('client_id'), 'td-id');
  assert.equal(to.searchParams.get('scope'), 'data:read');
  assert.match(res.headers['set-cookie'], /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  assert.ok(stateMatches({ headers: { cookie: cookieFrom(res) } }, 'todoist', to.searchParams.get('state')));
});

test('todoist: the callback saves the token only when the state matches', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fetched = [];
  const fetchImpl = async (url, opts) => {
    fetched.push([url, opts?.body?.toString()]);
    if (url.endsWith('/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'new-td-token' }));
    return new Response(JSON.stringify({ email: 'me@todoist.example' }));
  };
  const handler = makeTodoistConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: ENV, fetchImpl });
  const start = await call(handler, { url: '/api/todoist-connect' });
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = cookieFrom(start);

  let res = await call(handler, { url: `/api/todoist-connect?code=abc&state=wrong`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=todoist');
  assert.equal(fetched.length, 0);

  res = await call(handler, { url: `/api/todoist-connect?error=access_denied&state=${state}`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=todoist');

  res = await call(handler, { url: `/api/todoist-connect?code=abc&state=${state}`, cookie });
  assert.equal(res.headers.location, 'https://vex.example/?connected=todoist');
  assert.match(res.headers['set-cookie'], /Max-Age=0/);
  assert.match(fetched[0][1], /client_secret=td-secret/);
  assert.deepEqual(await conns.tokens(userId), { todoist: 'new-td-token' });
  assert.equal((await conns.list(userId))[0].label, 'me@todoist.example');
  await conns.remove(userId, 'todoist');
});

test('todoist: signed out goes home; not set up comes back with an error', async () => {
  let res = await call(makeTodoistConnect({ getUser: async () => null, getConnections: () => conns, env: ENV }), { url: '/api/todoist-connect' });
  assert.equal(res.headers.location, 'https://vex.example/');
  res = await call(makeTodoistConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: { BETTER_AUTH_URL: 'https://vex.example' } }), { url: '/api/todoist-connect' });
  assert.equal(res.headers.location, 'https://vex.example/?connect_error=todoist');
});

test('trello: start sends the person to Trello, read-only, returning to the site with a state', async () => {
  const handler = makeTrelloConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: ENV });
  const res = await call(handler, { url: '/api/trello-connect' });
  const to = new URL(res.headers.location);
  assert.equal(to.origin + to.pathname, 'https://trello.com/1/authorize');
  assert.equal(to.searchParams.get('scope'), 'read');
  assert.equal(to.searchParams.get('key'), 'trello-key');
  const back = new URL(to.searchParams.get('return_url'));
  assert.equal(back.origin, 'https://vex.example');
  assert.equal(back.searchParams.get('connect'), 'trello');
  assert.ok(stateMatches({ headers: { cookie: cookieFrom(res) } }, 'trello', back.searchParams.get('state')));
});

test('trello: the token is saved only with the right state and after Trello accepts it', async () => {
  const token = 'a'.repeat(64);
  let accepted = false;
  const fetchImpl = async (url) => (accepted && url.includes('/members/me')
    ? new Response(JSON.stringify({ username: 'sam' })) : new Response('invalid token', { status: 401 }));
  const handler = makeTrelloConnect({ getUser: async () => ({ id: userId }), getConnections: () => conns, env: ENV, fetchImpl });
  const start = await call(handler, { url: '/api/trello-connect' });
  const state = new URL(new URL(start.headers.location).searchParams.get('return_url')).searchParams.get('state');
  const cookie = cookieFrom(start);

  let res = await call(handler, { method: 'POST', cookie, body: { token, state: 'wrong' } });
  assert.deepEqual([res.statusCode, res.body], [400, { error: "Trello wasn't connected. Try again." }]);
  res = await call(handler, { method: 'POST', cookie, body: { token, state } });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(await conns.tokens(userId), {});

  accepted = true;
  res = await call(handler, { method: 'POST', cookie, body: JSON.stringify({ token, state }) });
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true }]);
  assert.deepEqual(await conns.tokens(userId), { trello: token });
  assert.equal((await conns.list(userId))[0].label, 'sam');
});

test('connections: lists each tool without tokens, and disconnecting Trello revokes its token', async () => {
  const revoked = [];
  const fetchImpl = async (url, opts) => { if (opts?.method === 'DELETE') revoked.push(url); return new Response('{}'); };
  const handler = makeConnectionsHandler({ getUser: async () => ({ id: userId, email: 'c@example.com' }), getConnections: () => conns, env: ENV, fetchImpl });
  let res = await call(handler);
  assert.equal(res.body.owner, false);
  assert.equal(res.body.tools.trello.connected, true);
  assert.equal(res.body.tools.trello.label, 'sam');
  assert.deepEqual(res.body.tools.todoist, { available: true, connected: false, label: null, since: null });
  assert.ok(!JSON.stringify(res.body).includes('aaaa'));

  res = await call(handler, { method: 'DELETE', url: '/api/connections?provider=trello' });
  assert.equal(res.statusCode, 200);
  assert.equal(revoked.length, 1);
  assert.match(revoked[0], /\/1\/tokens\/a{64}\?/);
  assert.deepEqual(await conns.tokens(userId), {});
  res = await call(handler, { method: 'DELETE', url: '/api/connections?provider=outlook' });
  assert.equal(res.statusCode, 400);
});

test('connections: signed out gives 401', async () => {
  const res = await call(makeConnectionsHandler({ getUser: async () => null, getConnections: () => conns, env: ENV }));
  assert.equal(res.statusCode, 401);
});

test('sourceEnv: a person gets their own tokens; only owners also get the site tools', () => {
  const env = { OPENROUTER_API_KEY: 'k', OWNER_EMAILS: 'owner@x.org', TRELLO_KEY: 'tk', TODOIST_TOKEN: 'site-td', GMAIL_APP_PASSWORD: 'pw' };
  assert.deepEqual(sourceEnv(env, { email: 'p@x.org' }, { todoist: 'mine', trello: 'mytr' }),
    { OPENROUTER_API_KEY: 'k', TODOIST_TOKEN: 'mine', TRELLO_KEY: 'tk', TRELLO_TOKEN: 'mytr' });
  assert.deepEqual(sourceEnv(env, { email: 'p@x.org' }), { OPENROUTER_API_KEY: 'k' });
  const owner = sourceEnv(env, { email: 'owner@x.org' }, { todoist: 'mine' });
  assert.equal(owner.TODOIST_TOKEN, 'mine');
  assert.equal(owner.GMAIL_APP_PASSWORD, 'pw');
});

test('sourceEnv: connected Google Calendar and Gmail come with the Google client to refresh them', () => {
  const env = { OPENROUTER_API_KEY: 'k', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec', GCAL_PERSONAL_ICS_URL: 'https://x/a.ics' };
  assert.deepEqual(sourceEnv(env, { email: 'p@x.org' }, { gcal: 'r1', gmail: 'r2' }),
    { OPENROUTER_API_KEY: 'k', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec', GCAL_REFRESH_TOKEN: 'r1', GMAIL_REFRESH_TOKEN: 'r2' });
  assert.deepEqual(sourceEnv(env, { email: 'p@x.org' }, { gmail: 'r2' }),
    { OPENROUTER_API_KEY: 'k', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec', GMAIL_REFRESH_TOKEN: 'r2' });
  assert.deepEqual(sourceEnv(env, { email: 'p@x.org' }), { OPENROUTER_API_KEY: 'k' });
});

test('canvas: a feed link is checked, saved sealed, labelled with the school host, and used for the brief', async () => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    if (url.includes('broken')) return new Response('nope', { status: 404 });
    if (url.includes('page')) return new Response('<html>Log in</html>');
    return new Response('BEGIN:VCALENDAR\nEND:VCALENDAR');
  };
  const handler = makeConnectionsHandler({ getUser: async () => ({ id: userId, email: 'c@example.com' }), getConnections: () => conns, env: ENV, fetchImpl });
  const post = (link) => call(handler, { method: 'POST', body: { provider: 'canvas', link } });

  for (const bad of ['', 'not a link', 'http://school.instructure.com/feeds/calendars/user_a.ics',
    'https://school.instructure.com/courses/1', 'https://localhost/feeds/calendars/user_a.ics',
    'https://10.0.0.1/feeds/calendars/user_a.ics', 'https://[::1]/feeds/calendars/user_a.ics']) {
    const res = await post(bad);
    assert.equal(res.statusCode, 400, bad);
  }
  assert.equal(fetched.length, 0);
  let res = await post('https://school.instructure.com/feeds/calendars/user_broken.ics');
  assert.deepEqual([res.statusCode, res.body.error], [400, 'Feed link not found. It may have been reset; copy a fresh one']);
  res = await post('https://school.instructure.com/feeds/calendars/user_page.ics');
  assert.match(res.body.error, /web page/);
  assert.deepEqual(await conns.tokens(userId), {});

  res = await post(' webcal://school.instructure.com/feeds/calendars/user_abc.ics ');
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true }]);
  const link = 'https://school.instructure.com/feeds/calendars/user_abc.ics';
  assert.deepEqual(await conns.tokens(userId), { canvas: link });
  const { rows } = await pg.pool.query("select token from vex_connection where provider = 'canvas'");
  assert.ok(!rows[0].token.includes('user_abc'));
  res = await call(handler);
  assert.deepEqual([res.body.tools.canvas.connected, res.body.tools.canvas.label], [true, 'school.instructure.com']);
  assert.ok(!JSON.stringify(res.body).includes('user_abc'));
  assert.equal(sourceEnv({ CANVAS_ICS_URL: 'https://owner/feeds/calendars/o.ics' }, { email: 'c@example.com' }, { canvas: link }).CANVAS_ICS_URL, link);

  res = await call(handler, { method: 'POST', body: { provider: 'todoist', link } });
  assert.equal(res.statusCode, 400);
  res = await call(handler, { method: 'DELETE', url: '/api/connections?provider=canvas' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(await conns.tokens(userId), {});
});

test('another calendar: any public calendar feed link is checked and saved; it is used for the brief', async () => {
  const fetchImpl = async (url) => (String(url).includes('page') ? new Response('<html>Sign in</html>') : new Response('BEGIN:VCALENDAR\nEND:VCALENDAR'));
  const handler = makeConnectionsHandler({ getUser: async () => ({ id: userId, email: 'c@example.com' }), getConnections: () => conns, env: ENV, fetchImpl });
  const post = (link) => call(handler, { method: 'POST', body: { provider: 'ical', link } });
  assert.equal((await post('https://localhost/cal.ics')).statusCode, 400);
  assert.match((await post('https://moodle.example.edu/page.ics')).body.error, /web page/);
  const res = await post('webcal://moodle.example.edu/calendar/export_execute.php?authtoken=abc');
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true }]);
  assert.deepEqual(await conns.tokens(userId), { ical: 'https://moodle.example.edu/calendar/export_execute.php?authtoken=abc' });
  assert.equal((await call(handler)).body.tools.ical.label, 'moodle.example.edu');
  assert.equal(sourceEnv({}, { email: 'c@example.com' }, { ical: 'https://x.example/a.ics', gtasks: 'g' }).OTHER_ICS_URL, 'https://x.example/a.ics');
  assert.equal(sourceEnv({ GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's' }, { email: 'c@example.com' }, { gtasks: 'g' }).GTASKS_REFRESH_TOKEN, 'g');
  await conns.remove(userId, 'ical');
});
