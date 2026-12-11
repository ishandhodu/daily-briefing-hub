import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeAuth, makeSchemaCheck } from '../lib/accounts.js';
import { makeStore, cleanPatch, mergeState } from '../lib/store.js';
import { startPostgres, AUTH_ENV, signedInCookie } from './helpers/pglite.js';

const NOW = new Date('2026-12-09T15:00:00Z');

test('cleanPatch keeps known fields and drops the rest', () => {
  assert.deepEqual(cleanPatch({ theme: 'night', onboarded: true, admin: true, profile: { name: 'Ana', muse: 'shade', x: 1 } }, NOW),
    { theme: 'night', onboarded: true, profile: { name: 'Ana', muse: 'shade' } });
  assert.deepEqual(cleanPatch({ theme: 'neon', profile: { muse: '<b>' } }, NOW), { profile: {} });
  assert.deepEqual(cleanPatch(null), {});
  assert.deepEqual(cleanPatch('x'), {});
});

test('cleanPatch keeps recent, well-formed days and cleans their lists', () => {
  const patch = cleanPatch({
    done: { '2026-12-9': ['a', 'a', 7, 'b'], '2026-9-1': ['old'], 'yesterday': ['x'], '2026-12-8': 'nope' },
    saved: { '2026-12-9': [{ key: 'k', title: 'T', time: null, extra: 1 }, { title: 'no key' }, null] },
  }, NOW);
  assert.deepEqual(patch.done, { '2026-12-9': ['a', 'b'] });
  assert.deepEqual(patch.saved, { '2026-12-9': [{ key: 'k', title: 'T', time: null }] });
  const big = cleanPatch({ done: { '2026-12-9': Array.from({ length: 500 }, (_, i) => `k${i}`) } }, NOW);
  assert.equal(big.done['2026-12-9'].length, 200);
});

test('mergeState merges profile, replaces a day, and drops days past 60', () => {
  const current = { theme: 'focus', profile: { name: 'Ana', muse: 'ward' }, done: { '2026-12-8': ['a'], '2026-10-1': ['old'] }, saved: {} };
  const next = mergeState(current, { profile: { muse: 'grok' }, done: { '2026-12-9': ['b'] } }, NOW);
  assert.deepEqual(next, { theme: 'focus', profile: { name: 'Ana', muse: 'grok' }, done: { '2026-12-8': ['a'], '2026-12-9': ['b'] }, saved: {} });
  assert.deepEqual(mergeState(null, { theme: 'night' }, NOW), { theme: 'night', done: {}, saved: {} });
});

let pg, store, userId, otherId;
before(async () => {
  pg = await startPostgres();
  const auth = makeAuth(pg.pool, AUTH_ENV);
  await makeSchemaCheck(auth, pg.pool)();
  store = makeStore(pg.pool);
  userId = (await signedInCookie(auth, { email: 'a@example.com' })).user.id;
  otherId = (await signedInCookie(auth, { email: 'b@example.com' })).user.id;
});
after(async () => { await pg.stop(); });

test('store: state is null at first, then saved and merged', async () => {
  assert.equal(await store.getState(userId), null);
  await store.putState(userId, { theme: 'night', profile: { name: 'Ana', muse: 'ward' }, done: { '2026-12-9': ['a'] } }, NOW);
  await store.putState(userId, { profile: { muse: 'grok' }, saved: { '2026-12-9': [{ key: 'k', title: 'T', time: '9:00 AM' }] } }, NOW);
  assert.deepEqual(await store.getState(userId), {
    theme: 'night', profile: { name: 'Ana', muse: 'grok' },
    done: { '2026-12-9': ['a'] }, saved: { '2026-12-9': [{ key: 'k', title: 'T', time: '9:00 AM' }] },
  });
  assert.equal(await store.getState(otherId), null);
});

test('store: refuses a state that is too large and keeps the old one', async () => {
  const before = await store.getState(userId);
  const huge = {};
  for (let d = 0; d < 50; d++) {
    const day = new Date(NOW.getTime() - d * 864e5);
    huge[`${day.getUTCFullYear()}-${day.getUTCMonth() + 1}-${day.getUTCDate()}`] = Array.from({ length: 200 }, (_, i) => ({ key: `k${i}`.padEnd(250, 'x'), title: 't' }));
  }
  await assert.rejects(store.putState(userId, { saved: huge }, NOW), { code: 'TOO_LARGE' });
  assert.deepEqual(await store.getState(userId), before);
  await store.putState(userId, { theme: 'focus' }, NOW); // the connection still works
});

test('store: briefs are one per person per day', async () => {
  assert.equal(await store.getBrief(userId, '2026-12-09'), null);
  await store.putBrief(userId, '2026-12-09', { inputHash: 'h1', payload: { status: 'ok', entries: [] }, modelCalls: 1 });
  await store.putBrief(userId, '2026-12-09', { inputHash: 'h2', payload: { status: 'empty' }, modelCalls: 2 });
  await store.putBrief(otherId, '2026-12-09', { inputHash: 'x', payload: { status: 'ok' }, modelCalls: 1 });
  assert.deepEqual(await store.getBrief(userId, '2026-12-09'), { inputHash: 'h2', payload: { status: 'empty' }, modelCalls: 2 });
  assert.equal(await store.getBrief(userId, '2026-12-10'), null);
});

test('claimModelCall counts atomically and stops at the limit, even for requests sent together', async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => store.claimModelCall(userId, '2026-11-30', 3)));
  assert.deepEqual(results.filter((r) => r !== null).sort(), [1, 2, 3]);
  assert.equal(results.filter((r) => r === null).length, 5);
  assert.equal(await store.claimModelCall(otherId, '2026-11-30', 3), 1, 'each person has their own count');
  assert.equal(await store.claimModelCall(userId, '2026-12-01', 3), 1, 'each day starts again');
  assert.equal(await store.claimModelCall(userId, '2026-12-02', 0), null, 'a limit of 0 allows none');
});

test('guide: free during setup, locked when setup ends, then one change a week', () => {
  const day = (n) => new Date(Date.UTC(2026, 11, n, 12));
  // During setup: any number of changes.
  let s = mergeState(null, { profile: { muse: 'ward' } }, day(1));
  s = mergeState(s, { profile: { muse: 'scarlet' } }, day(1));
  assert.equal(s.profile.muse, 'scarlet');
  assert.equal(s.profile.museChangedAt, undefined);
  // Finishing setup locks the pick.
  s = mergeState(s, { onboarded: true }, day(1));
  assert.equal(s.profile.museChangedAt, day(1).toISOString());
  // Within the week: refused, the name still saves.
  s = mergeState(s, { profile: { name: 'Sam', muse: 'grub' } }, day(5));
  assert.deepEqual([s.profile.muse, s.profile.name], ['scarlet', 'Sam']);
  // A week later: allowed once, which starts a new week.
  s = mergeState(s, { profile: { muse: 'grub' } }, day(8));
  assert.equal(s.profile.muse, 'grub');
  s = mergeState(s, { profile: { muse: 'ward' } }, day(9));
  assert.equal(s.profile.muse, 'grub');
  // Sending the same guide again changes nothing.
  assert.equal(mergeState(s, { profile: { muse: 'grub' } }, day(9)).profile.museChangedAt, day(8).toISOString());
  // The page can't set the lock time itself.
  assert.deepEqual(cleanPatch({ profile: { muse: 'ward', museChangedAt: '2000-01-01' } }).profile, { muse: 'ward' });
});

test('guide: someone who finished setup before the lock existed can change once, then it locks', () => {
  let s = { onboarded: true, profile: { name: 'A', muse: 'ward' } };
  s = mergeState(s, { profile: { muse: 'grub' } }, new Date('2026-12-11T12:00:00Z'));
  assert.equal(s.profile.muse, 'grub');
  assert.equal(mergeState(s, { profile: { muse: 'ward' } }, new Date('2026-12-12T12:00:00Z')).profile.muse, 'grub');
});

test('brief layout: three choices, free before setup ends, then one change a week', () => {
  const day = (n) => new Date(Date.UTC(2026, 11, n, 12));
  assert.equal(cleanPatch({ layout: 'grid' }).layout, undefined, 'unknown layouts are dropped');
  assert.equal(cleanPatch({ layoutChangedAt: '2000-01-01' }).layoutChangedAt, undefined);
  let s = mergeState(null, { layout: 'timeline' }, day(1));
  s = mergeState(s, { layout: 'focus' }, day(1));
  assert.deepEqual([s.layout, s.layoutChangedAt], ['focus', undefined]);
  s = mergeState(s, { onboarded: true }, day(1));
  s = mergeState(s, { layout: 'timeline' }, day(2));
  assert.deepEqual([s.layout, s.layoutChangedAt], ['timeline', day(2).toISOString()]);
  s = mergeState(s, { layout: 'sections' }, day(5));
  assert.equal(s.layout, 'timeline', 'locked for the week');
  s = mergeState(s, { layout: 'sections' }, day(9));
  assert.equal(s.layout, 'sections');
  assert.equal(mergeState(s, { layout: 'sections' }, day(10)).layoutChangedAt, day(9).toISOString(), 'same layout changes nothing');
});
