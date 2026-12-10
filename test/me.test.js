import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeMeHandler } from '../api/me.js';
import { isOwner } from '../lib/accounts.js';

function fakeRes() {
  const res = { code: 200, body: undefined };
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
const USER = { id: 'u1', email: 'a@example.com', name: 'Ana', image: null };

function setup({ user = USER, store, env = {}, briefs = new Map() } = {}) {
  const saved = new Map();
  const calls = [];
  const fake = store || {
    async getState(id) { return saved.get(id) ?? null; },
    async putState(id, patch) { calls.push([id, patch]); const next = { ...saved.get(id), ...patch }; saved.set(id, next); return next; },
    async getBrief(id, day) { return briefs.get(`${id}:${day}`) ?? null; },
  };
  const now = () => new Date('2026-12-10T15:00:00Z');
  return { handler: makeMeHandler({ getUser: async () => user, getStore: () => fake, env, now }), calls };
}
const run = async (handler, method, body) => { const res = fakeRes(); await handler({ method, body, headers: {} }, res); return res; };

test('me: signed out gives 401', async () => {
  const res = await run(setup({ user: null }).handler, 'GET');
  assert.deepEqual([res.code, res.body], [401, { error: 'Sign in again.' }]);
});

test('me: other methods give 405', async () => {
  const res = await run(setup().handler, 'POST', {});
  assert.equal(res.code, 405);
});

test('me: GET returns the user and null state the first time, then the saved state', async () => {
  const { handler } = setup();
  let res = await run(handler, 'GET');
  assert.deepEqual(res.body, {
    user: { name: 'Ana', email: 'a@example.com', image: null, since: null },
    access: { tools: false },
    usage: { briefs: 0, limit: 10 },
    state: null,
  });
  res = await run(handler, 'PUT', JSON.stringify({ theme: 'night' }));
  assert.deepEqual(res.body, { state: { theme: 'night' } });
  res = await run(handler, 'GET');
  assert.deepEqual(res.body.state, { theme: 'night' });
});

test('me: GET says whether the tools apply and how many briefs were made today', async () => {
  const briefs = new Map([['u1:2026-12-10', { modelCalls: 3 }], ['u1:2026-12-09', { modelCalls: 9 }]]);
  const user = { ...USER, since: '2026-12-09T20:00:00.000Z' };
  const { handler } = setup({ user, briefs, env: { OWNER_EMAILS: 'a@example.com', BRIEF_DAILY_LIMIT: '5' } });
  const res = await run(handler, 'GET');
  assert.equal(res.body.user.since, '2026-12-09T20:00:00.000Z');
  assert.deepEqual(res.body.access, { tools: true });
  assert.deepEqual(res.body.usage, { briefs: 3, limit: 5 });
});

test('me: too large gives 413; other failures give a plain 500', async (t) => {
  t.mock.method(console, 'error', () => {});
  const tooBig = Object.assign(new Error('State too large'), { code: 'TOO_LARGE' });
  let res = await run(setup({ store: { putState: async () => { throw tooBig; } } }).handler, 'PUT', {});
  assert.equal(res.code, 413);
  res = await run(setup({ store: { getState: async () => { throw new Error('db down at host x'); }, getBrief: async () => null } }).handler, 'GET');
  assert.deepEqual([res.code, res.body], [500, { error: "Couldn't load your settings." }]);
});

test('isOwner matches OWNER_EMAILS, ignoring case and spaces', () => {
  assert.equal(isOwner('A@Example.com', ' a@example.com , b@x.org'), true);
  assert.equal(isOwner('c@x.org', 'a@example.com,b@x.org'), false);
  assert.equal(isOwner('a@example.com', ''), false);
  assert.equal(isOwner('a@example.com', undefined), false);
  assert.equal(isOwner('', 'a@example.com'), false);
});

test('isOwner ignores quote marks pasted around the emails', () => {
  assert.equal(isOwner('a@example.com', '"a@example.com"'), true);
  assert.equal(isOwner('b@x.org', "'a@example.com', 'b@x.org'"), true);
  assert.equal(isOwner('a@example.com', '"a@example.com, b@x.org"'), true);
});
