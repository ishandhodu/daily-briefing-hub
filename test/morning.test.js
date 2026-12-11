import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeStore } from '../lib/store.js';
import { activeUsers, runMorning, QUESTION } from '../api/morning.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

const WHEN = new Date('2026-12-05T10:45:00Z'); // 5:45 AM in New York
const SOURCES = [{ name: 'Todoist', configured: true, ok: true, error: null }];

let pg, store, people;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  store = makeStore(pg.pool);
  people = {};
  for (const key of ['owner', 'connected', 'nothing', 'away']) {
    people[key] = (await signedInCookie(auth, { email: `${key}@example.com` })).user;
  }
  // "away" last used VEX a month ago.
  await pg.pool.query(`update "session" set "updatedAt" = now() - interval '30 days' where "userId" = $1`, [people.away.id]);
});
after(async () => { await pg.stop(); });

test('morning: only people active in the last two weeks are picked', async () => {
  const emails = (await activeUsers(pg.pool)).map((u) => u.email).sort();
  assert.deepEqual(emails, ['connected@example.com', 'nothing@example.com', 'owner@example.com']);
});

test('morning: builds and saves briefs for owners and people with tools, skips the rest, survives a failure', async (t) => {
  t.mock.method(console, 'error', () => {});
  const asked = [];
  const env = { OWNER_EMAILS: 'owner@example.com', OPENROUTER_API_KEY: 'k' };
  const tokens = { [people.connected.id]: { todoist: 'td' }, broken: { todoist: 'x' } };
  const users = [...await activeUsers(pg.pool), { id: 'broken', email: 'b@example.com' }];
  const result = await runMorning({
    users,
    getTokens: async (id) => tokens[id] ?? {},
    store: {
      ...store,
      getBrief: (id, day) => (id === 'broken' ? Promise.reject(new Error('db down')) : store.getBrief(id, day)),
    },
    env,
    when: WHEN,
    gather: async () => ({ items: [{ id: 'td1', source: 'Todoist', kind: 'task', title: 'Essay', group: 'anytime' }], emails: [], sources: SOURCES }),
    ask: async (prompt) => { asked.push(JSON.parse(prompt.input).question); return JSON.stringify({ note: 'Morning', entries: [{ ids: ['td1'], title: 'Essay' }] }); },
  });
  assert.deepEqual(result, { built: 2, skipped: 1, failed: 1 });
  assert.deepEqual(asked, [QUESTION, QUESTION]);
  for (const key of ['owner', 'connected']) {
    const saved = await store.getBrief(people[key].id, '2026-12-05');
    assert.equal(saved.payload.status, 'ok');
    assert.equal(saved.modelCalls, 1);
  }
  assert.equal(await store.getBrief(people.nothing.id, '2026-12-05'), null);

  // A second run the same morning reuses the saved brief: no new model calls.
  await runMorning({ users: [people.owner], getTokens: async () => ({}), store, env, when: WHEN,
    gather: async () => { throw new Error('should not gather'); }, ask: async () => { throw new Error('should not ask'); } });
  assert.equal((await store.getBrief(people.owner.id, '2026-12-05')).modelCalls, 1);
});
