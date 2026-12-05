import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayBounds } from '../lib/today.js';
import { fetchTrello } from '../lib/sources/trello.js';

const bounds = todayBounds(new Date('2026-12-05T15:00:00Z'));
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

test('Trello: keeps open cards due today only', async () => {
  let url;
  const f = async (u) => {
    url = u;
    return ok([
      { name: 'Keep', due: '2026-12-05T16:00:00.000Z', dueComplete: false },
      { name: 'Tomorrow', due: '2026-12-06T16:00:00.000Z', dueComplete: false },
      { name: 'Done', due: '2026-12-05T16:00:00.000Z', dueComplete: true },
      { name: 'NoDue', due: null, dueComplete: false },
    ]);
  };
  const r = await fetchTrello('k', 't', bounds, f);
  assert.equal(url, 'https://api.trello.com/1/members/me/cards?fields=name,due,dueComplete&filter=open&key=k&token=t');
  assert.equal(r.name, 'Trello');
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], {
    id: '', source: 'Trello', kind: 'task', title: 'Keep', start: '2026-12-05T16:00:00.000Z', end: null,
    allDay: false, overdue: false, group: 'morning', time: '11:00 AM',
  });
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
