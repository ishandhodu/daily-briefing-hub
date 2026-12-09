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
  assert.deepEqual(names, ['account', 'session', 'user', 'verification', 'vex_briefing', 'vex_state']);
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
  assert.deepEqual(await userFrom(auth, { headers: { cookie } }), { id: user.id, email: 'a@example.com', name: 'Ana', image: null });
  assert.equal(await userFrom(auth, { headers: {} }), null);
  assert.equal(await userFrom(auth, { headers: { cookie: cookie.slice(0, -4) + 'AAAA' } }), null);
  const res = await fetch(`${base}/api/auth/get-session`, { headers: { cookie } });
  assert.equal((await res.json()).user.email, 'a@example.com');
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
