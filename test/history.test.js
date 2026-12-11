import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeStore } from '../lib/store.js';
import { makeHistoryHandler, daySummary } from '../api/history.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

const NOW = new Date('2026-12-05T15:00:00Z');
const brief = (note) => ({
  status: 'ok', note, sources: [],
  entries: [{ title: 'Essay', kind: 'task' }, { title: 'Standup', kind: 'event' }, { title: 'Gym', kind: 'task' }],
  email: { summary: 'Reply to Lee.', sections: [{ key: 'action', emails: [{ from: 'Lee' }] }, { key: 'spam', emails: [{}, {}] }] },
  school: { assignments: [{ title: 'Memo' }] },
});

let pg, store, me, other;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  store = makeStore(pg.pool);
  me = (await signedInCookie(auth, { email: 'me@example.com' })).user;
  other = (await signedInCookie(auth, { email: 'other@example.com' })).user;
  for (const day of ['2026-12-05', '2026-12-04', '2026-12-02', '2026-09-01']) {
    await store.putBrief(me.id, day, { inputHash: 'h', payload: brief(`Note ${day}`), modelCalls: 1 });
  }
  await store.putBrief(other.id, '2026-12-03', { inputHash: 'h', payload: brief('Not mine'), modelCalls: 1 });
});
after(async () => { await pg.stop(); });

const call = async (handler, url = '/api/history') => {
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  await handler({ method: 'GET', url, headers: {} }, res);
  return res;
};
const handler = (user = me) => makeHistoryHandler({ getUser: async () => user, getStore: () => store, now: () => NOW });

test('history: lists only my past days, newest first, without today, as summaries', async () => {
  const res = await call(handler());
  assert.deepEqual(res.body.days.map((d) => d.day), ['2026-12-04', '2026-12-02', '2026-09-01']);
  assert.deepEqual(res.body.days[0], { day: '2026-12-04', status: 'ok', note: 'Note 2026-12-04', tasks: 2, events: 1, assignments: 1, emails: 1 });
});

test('history: one day gives that saved brief; other people\'s days and bad days do not', async () => {
  let res = await call(handler(), '/api/history?day=2026-12-02');
  assert.equal(res.body.brief.note, 'Note 2026-12-02');
  res = await call(handler(), '/api/history?day=2026-12-03');
  assert.equal(res.statusCode, 404);
  res = await call(handler(), '/api/history?day=yesterday');
  assert.equal(res.statusCode, 400);
  res = await call(handler(null));
  assert.equal(res.statusCode, 401);
});

test('daySummary copes with empty and odd briefs', () => {
  assert.deepEqual(daySummary('2026-12-01', { status: 'empty', message: 'x' }),
    { day: '2026-12-01', status: 'empty', note: '', tasks: 0, events: 0, assignments: 0, emails: 0 });
  assert.equal(daySummary('2026-12-01', null).status, 'empty');
});

test('pruneBriefs removes everyone\'s briefs from before the cut-off day only', async () => {
  assert.equal(await store.pruneBriefs('2026-10-06'), 1);
  assert.equal(await store.getBrief(me.id, '2026-09-01'), null);
  assert.ok(await store.getBrief(me.id, '2026-12-02'));
  assert.ok(await store.getBrief(other.id, '2026-12-03'));
});
