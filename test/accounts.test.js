import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { toNodeHandler } from 'better-auth/node';
import { makeAuth, makeSchemaCheck, userFrom, authBaseURL } from '../lib/accounts.js';
import { authUrl } from '../api/auth.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

let pg, auth, server, base;
before(async () => {
  pg = await startPostgres();
  auth = makeAuth(pg.pool, AUTH_ENV);
  const ensure = makeSchemaCheck(auth, pg.pool);
  await ensure();
  await ensure(); // a second run is a no-op
  // Like api/auth.js: fix up the URL, then hand over to Better Auth.
  const handle = toNodeHandler(auth);
  server = http.createServer((req, res) => { req.url = authUrl(req.url); return handle(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await pg.stop();
});

test('schema check creates the Better Auth and VEX tables', async () => {
  const { rows } = await pg.pool.query(`select table_name from information_schema.tables where table_schema = 'public'`);
  const names = rows.map((r) => r.table_name).sort();
  assert.deepEqual(names, ['account', 'session', 'user', 'verification', 'vex_briefing', 'vex_connection', 'vex_state', 'vex_usage']);
});

test('get-session is null when signed out', async () => {
  const res = await fetch(`${base}/api/auth/get-session`);
  assert.equal(res.status, 200);
  assert.equal(await res.json(), null);
});

test('sign-in/social sends the browser to Google with the right callback', async () => {
  const res = await fetch(`${base}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: AUTH_ENV.BETTER_AUTH_URL },
    body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
  });
  assert.equal(res.status, 200);
  const url = new URL((await res.json()).url);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'test-client-id');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/callback/google');
  assert.equal(url.searchParams.get('prompt'), 'select_account');
  assert.match(url.searchParams.get('scope'), /email/);
});

test('userFrom reads the session cookie, and is null without one', async () => {
  const { user, cookie } = await signedInCookie(auth, { email: 'a@example.com', name: 'Ana' });
  const me = await userFrom(auth, { headers: { cookie } });
  assert.deepEqual({ ...me, since: undefined }, { id: user.id, email: 'a@example.com', name: 'Ana', image: null, since: undefined });
  assert.equal(me.since, new Date(user.createdAt).toISOString());
  assert.equal(await userFrom(auth, { headers: {} }), null);
  assert.equal(await userFrom(auth, { headers: { cookie: cookie.slice(0, -4) + 'AAAA' } }), null);
  const res = await fetch(`${base}/api/auth/get-session`, { headers: { cookie } });
  assert.equal((await res.json()).user.email, 'a@example.com');
});

test('the profile page can list devices and sign out the others', async () => {
  const { createHmac } = await import('node:crypto');
  const { user, cookie } = await signedInCookie(auth, { email: 'devices@example.com' });
  const ctx = await auth.$context;
  const other = await ctx.internalAdapter.createSession(user.id);
  const sig = createHmac('sha256', ctx.secret).update(other.token).digest('base64');
  const otherCookie = `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${other.token}.${sig}`)}`;

  let res = await fetch(`${base}/api/auth/list-sessions`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => 'createdAt' in x && 'userAgent' in x));

  res = await fetch(`${base}/api/auth/revoke-other-sessions`, {
    method: 'POST', headers: { cookie, origin: AUTH_ENV.BETTER_AUTH_URL, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/auth/list-sessions`, { headers: { cookie } });
  assert.equal((await res.json()).length, 1);
  assert.equal(await userFrom(auth, { headers: { cookie: otherCookie } }), null);
});

test('authUrl rebuilds the path from either URL shape Vercel may pass', () => {
  assert.equal(authUrl('/api/auth?__path=sign-in/social'), '/api/auth/sign-in/social');
  assert.equal(authUrl('/api/auth?__path=callback/google&code=c1&state=s1'), '/api/auth/callback/google?code=c1&state=s1');
  assert.equal(authUrl('/api/auth/callback/google?code=c1&__path=callback/google'), '/api/auth/callback/google?code=c1');
  assert.equal(authUrl('/api/auth/get-session'), '/api/auth/get-session');
});

test('rewritten requests reach Better Auth', async () => {
  const res = await fetch(`${base}/api/auth?__path=sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: AUTH_ENV.BETTER_AUTH_URL },
    body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
  });
  assert.equal(res.status, 200);
  assert.match((await res.json()).url, /^https:\/\/accounts\.google\.com\//);
  const session = await fetch(`${base}/api/auth?__path=get-session`);
  assert.equal(await session.json(), null);
});

test('authBaseURL: BETTER_AUTH_URL first, then the preview branch address', () => {
  assert.equal(authBaseURL({ BETTER_AUTH_URL: 'https://a.example', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'b.vercel.app' }), 'https://a.example');
  assert.equal(authBaseURL({ VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'app-git-accounts.vercel.app' }), 'https://app-git-accounts.vercel.app');
  assert.equal(authBaseURL({ VERCEL_ENV: 'production', VERCEL_BRANCH_URL: 'x.vercel.app' }), undefined);
  assert.equal(authBaseURL({}), undefined);
});
