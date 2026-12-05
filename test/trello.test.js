import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayBounds } from '../lib/today.js';
import { fetchTrello } from '../lib/sources/trello.js';

const bounds = todayBounds(new Date('2026-12-05T15:00:00Z'));
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

const BOARDS = 'https://api.trello.com/1/members/me/boards?filter=open&fields=id&key=k&token=t';
const cardsUrl = (id) => `https://api.trello.com/1/boards/${id}/cards?fields=name,due,dueComplete&filter=open&key=k&token=t`;
// Fake fetch routed by exact URL; unknown URLs fail the test.
const routed = (routes, seen = []) => async (u) => {
  seen.push(u);
  if (!(u in routes)) assert.fail(`unexpected request ${u}`);
  return routes[u];
};

test('Trello: keeps open cards due today only', async () => {
  const seen = [];
  const f = routed({
    [BOARDS]: ok([{ id: 'b1' }]),
    [cardsUrl('b1')]: ok([
      { name: 'Keep', due: '2026-12-05T16:00:00.000Z', dueComplete: false },
      { name: 'Tomorrow', due: '2026-12-06T16:00:00.000Z', dueComplete: false },
      { name: 'Done', due: '2026-12-05T16:00:00.000Z', dueComplete: true },
      { name: 'NoDue', due: null, dueComplete: false },
    ]),
  }, seen);
  const r = await fetchTrello('k', 't', bounds, f);
  assert.deepEqual(seen, [BOARDS, cardsUrl('b1')]);
  assert.equal(r.name, 'Trello');
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], {
    id: '', source: 'Trello', kind: 'task', title: 'Keep', start: '2026-12-05T16:00:00.000Z', end: null,
    allDay: false, overdue: false, group: 'morning', time: '11:00 AM',
  });
});

test('Trello: reads cards from every open board, sorted by due time', async () => {
  const f = routed({
    [BOARDS]: ok([{ id: 'b1' }, { id: 'b2' }]),
    [cardsUrl('b1')]: ok([{ name: 'Late', due: '2026-12-05T20:00:00.000Z', dueComplete: false }]),
    [cardsUrl('b2')]: ok([{ name: 'Early', due: '2026-12-05T14:00:00.000Z', dueComplete: false }]),
  });
  const r = await fetchTrello('k', 't', bounds, f);
  assert.deepEqual(r.items.map((i) => i.title), ['Early', 'Late']);
});

test('Trello: no boards -> ok with no items', async () => {
  const r = await fetchTrello('k', 't', bounds, routed({ [BOARDS]: ok([]) }));
  assert.deepEqual([r.ok, r.items], [true, []]);
});

test('Trello: one failing board makes the whole source fail', async () => {
  const f = routed({
    [BOARDS]: ok([{ id: 'b1' }, { id: 'b2' }]),
    [cardsUrl('b1')]: ok([{ name: 'Keep', due: '2026-12-05T16:00:00.000Z', dueComplete: false }]),
    [cardsUrl('b2')]: { ok: false, status: 403 },
  });
  const r = await fetchTrello('k', 't', bounds, f);
  assert.deepEqual([r.ok, r.error, r.items], [false, 'HTTP 403', []]);
});

test('Trello: no credentials -> configured false', async () => {
  for (const [k, t] of [['', ''], ['k', ''], ['', 't']]) {
    const r = await fetchTrello(k, t, bounds, async () => assert.fail('no fetch'));
    assert.deepEqual(r, { name: 'Trello', configured: false, ok: true, items: [], error: null });
  }
});

test('Trello: HTTP 401 -> ok false', async () => {
  const r = await fetchTrello('k', 't', bounds, async () => ({ ok: false, status: 401 }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'HTTP 401');
});

test('Trello: network error does not leak credentials', async () => {
  const r = await fetchTrello('KEY123', 'TOKEN456', bounds, async (url) => {
    throw new Error(`request to ${url} failed`);
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Network error');
  assert.ok(!r.error.includes('KEY123') && !r.error.includes('TOKEN456'));
});
