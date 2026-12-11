import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeConnections } from '../lib/connections.js';
import { makeStore } from '../lib/store.js';
import { makeAccountHandler } from '../api/account.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

let pg, conns, store, me, other;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  conns = makeConnections(pg.pool, AUTH_ENV.BETTER_AUTH_SECRET);
  store = makeStore(pg.pool);
  me = (await signedInCookie(auth, { email: 'me@example.com' })).user;
  other = (await signedInCookie(auth, { email: 'other@example.com' })).user;
});
after(async () => { await pg.stop(); });

const call = async (handler, method = 'DELETE') => {
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  await handler({ method, headers: {} }, res);
  return res;
};

test('delete account: revokes tool access, then removes the person and everything of theirs, and no one else', async () => {
  for (const id of [me.id, other.id]) {
    await store.putState(id, { profile: { name: 'X' } });
    await store.putBrief(id, '2026-12-05', { inputHash: 'h', payload: { status: 'ok' }, modelCalls: 1 });
    await store.claimModelCall(id, '2026-12-05', 10);
    await conns.save(id, 'gmail', `google-${id}`);
  }
  await conns.save(me.id, 'trello', 'trello-token');
  await conns.save(me.id, 'gcal', 'google-cal');
  const revoked = [];
  const handler = makeAccountHandler({
    getUser: async () => me, getConnections: () => conns, getPool: () => pg.pool,
    env: { TRELLO_KEY: 'k' }, fetchImpl: async (url) => { revoked.push(String(url)); return new Response('{}'); },
  });
  const res = await call(handler);
  assert.deepEqual([res.statusCode, res.body], [200, { ok: true }]);
  assert.equal(revoked.length, 2);
  assert.ok(revoked.some((u) => u.includes('api.trello.com/1/tokens/trello-token')));
  assert.ok(revoked.some((u) => u.startsWith('https://oauth2.googleapis.com/revoke')));

  for (const table of ['"user"', 'session', 'account', 'vex_state', 'vex_briefing', 'vex_usage', 'vex_connection']) {
    const col = table === '"user"' ? 'id' : ['session', 'account'].includes(table) ? '"userId"' : 'user_id';
    const mine = await pg.pool.query(`select count(*)::int as n from ${table} where ${col} = $1`, [me.id]);
    assert.equal(mine.rows[0].n, 0, `${table} still has my rows`);
  }
  assert.ok(await store.getState(other.id), "someone else's data is untouched");
  assert.deepEqual(await conns.tokens(other.id), { gmail: `google-${other.id}` });
});

test('delete account: only DELETE, only signed in', async () => {
  const handler = makeAccountHandler({ getUser: async () => null, getConnections: () => conns, getPool: () => pg.pool });
  assert.equal((await call(handler)).statusCode, 401);
  assert.equal((await call(handler, 'POST')).statusCode, 405);
});
