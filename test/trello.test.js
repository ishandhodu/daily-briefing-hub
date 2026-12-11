import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayBounds } from '../lib/today.js';
import { fetchTrello } from '../lib/sources/trello.js';

const bounds = todayBounds(new Date('2026-12-05T15:00:00Z'));
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

const BOARDS = 'https://api.trello.com/1/members/me/boards?filter=open&fields=id,name&key=k&token=t';
const cardsUrl = (id) => `https://api.trello.com/1/boards/${id}/cards?fields=name,due,dueComplete&filter=open&key=k&token=t`;
// Fake fetch routed by exact URL; unknown URLs fail the test, except a board's lists
// (looked up while searching for the projects list), which default to none.
const routed = (routes, seen = []) => async (u) => {
  seen.push(u);
  if (!(u in routes) && /\/boards\/[^/]+\/lists\?/.test(u)) return { ok: true, status: 200, json: async () => [] };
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
  assert.deepEqual(seen.filter((u) => !u.includes('/lists?')), [BOARDS, cardsUrl('b1')]);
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

const listsUrl = (id) => `https://api.trello.com/1/boards/${id}/lists?filter=open&fields=name&key=k&token=t`;
const listCardsUrl = (id) => `https://api.trello.com/1/lists/${id}/cards?fields=name,desc,due,dueComplete,labels,badges,shortUrl&key=k&token=t`;
const PROJECT_ROUTES = {
  [BOARDS]: ok([{ id: 'b1', name: 'Groceries' }, { id: 'b9', name: 'Studio Board' }, { id: 'b10', name: 'Later' }]),
  [cardsUrl('b1')]: ok([]),
  [cardsUrl('b9')]: ok([]),
  [cardsUrl('b10')]: ok([]),
  [listsUrl('b9')]: ok([{ id: 'l1', name: 'Ideas' }, { id: 'l2', name: 'Projects In-Progress' }, { id: 'l3', name: 'Done' }]),
  [listCardsUrl('l2')]: ok([
    {
      name: 'Brand refresh', desc: '**Goal:** new [logo](https://x.y) and site.\n\nOwner: Ishan', due: '2026-12-04T17:00:00.000Z', dueComplete: false,
      labels: [{ name: 'Design', color: 'green' }, { name: '', color: 'red' }], badges: { checkItems: 5, checkItemsChecked: 2 }, shortUrl: 'https://trello.com/c/abc',
    },
    { name: 'Pitch deck', desc: '', due: null, dueComplete: false, labels: [], badges: { checkItems: 0 }, shortUrl: 'javascript:alert(1)' },
  ]),
};

test('Trello: finds the first board with an in-progress list and lists its cards', async () => {
  const seen = [];
  const r = await fetchTrello('k', 't', bounds, routed(PROJECT_ROUTES, seen));
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, [], 'project cards are not today items');
  assert.equal(seen.includes(listsUrl('b10')), false, 'the search stops at the first match');
  assert.deepEqual([r.projects.board, r.projects.list, r.projects.error], ['Studio Board', 'Projects In-Progress', null]);
  assert.deepEqual(r.projects.cards, [
    {
      title: 'Brand refresh', url: 'https://trello.com/c/abc', due: '2026-12-04T17:00:00.000Z', dueLabel: 'Yesterday, 12:00 PM',
      done: false, overdue: true, labels: ['Design', 'red'], checklist: { done: 2, total: 5 }, excerpt: 'Goal: new logo and site. Owner: Ishan',
    },
    { title: 'Pitch deck', url: null, due: null, dueLabel: null, done: false, overdue: false, labels: [], checklist: null, excerpt: '' },
  ]);
});

test('Trello: says which board or list is missing instead of failing', async () => {
  const noBoard = await fetchTrello('k', 't', bounds, routed({ [BOARDS]: ok([{ id: 'b1', name: 'Groceries' }]), [cardsUrl('b1')]: ok([]) }));
  assert.deepEqual(noBoard.projects, { board: null, list: null, lists: [], cards: [], error: null });

  const routes = { ...PROJECT_ROUTES, [listsUrl('b9')]: ok([{ id: 'l1', name: 'Ideas' }]) };
  const nowhere = await fetchTrello('k', 't', bounds, routed(routes));
  assert.deepEqual([nowhere.projects.board, nowhere.projects.list], [null, null]);
  // A pinned board (TRELLO_PROJECT_BOARD) with no such list says which lists it has.
  const noList = await fetchTrello('k', 't', bounds, routed(routes), { board: 'studio' });
  assert.deepEqual([noList.projects.board, noList.projects.list, noList.projects.lists], ['Studio Board', null, ['Ideas']]);

  const broken = await fetchTrello('k', 't', bounds, routed({ ...PROJECT_ROUTES, [listCardsUrl('l2')]: { ok: false, status: 500 } }));
  assert.deepEqual([broken.ok, broken.projects.error], [true, 'HTTP 500']);
});

test('Trello: the board and list names can be changed', async () => {
  const routes = { ...PROJECT_ROUTES, [listCardsUrl('l1')]: ok([{ name: 'Someday', badges: {} }]) };
  const r = await fetchTrello('k', 't', bounds, routed(routes), { board: 'studio board', list: 'ideas' });
  assert.deepEqual(r.projects.cards.map((c) => c.title), ['Someday']);
});
