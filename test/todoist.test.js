import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayBounds } from '../lib/today.js';
import { fetchTodoist } from '../lib/sources/todoist.js';

const bounds = todayBounds(new Date('2026-12-05T15:00:00Z'));
const page = (results, next_cursor = null) => ({ ok: true, status: 200, json: async () => ({ results, next_cursor }) });

test('Todoist: dated task due today is anytime', async () => {
  const f = async () => page([{ content: 'Read case', due: { date: '2026-12-05' } }]);
  const r = await fetchTodoist('tok', bounds, f);
  assert.equal(r.name, 'Todoist');
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], {
    id: '', source: 'Todoist', kind: 'task', title: 'Read case', start: null, end: null,
    allDay: true, overdue: false, group: 'anytime', time: null,
  });
});

test('Todoist: timed task uses its time', async () => {
  const f = async () => page([{ content: 'Call', due: { date: '2026-12-05', datetime: '2026-12-05T15:00:00Z' } }]);
  const [it] = (await fetchTodoist('tok', bounds, f)).items;
  assert.equal(it.time, '10:00 AM');
  assert.equal(it.group, 'morning');
  assert.equal(it.allDay, false);
  assert.equal(it.start, '2026-12-05T15:00:00.000Z');
});

test('Todoist: overdue task is flagged', async () => {
  const f = async () => page([{ content: 'Late', due: { date: '2026-12-03' } }]);
  const [it] = (await fetchTodoist('tok', bounds, f)).items;
  assert.equal(it.overdue, true);
  assert.equal(it.group, 'anytime');
});

test('Todoist: overdue timed task is anytime with no time', async () => {
  const f = async () => page([{ content: 'Late timed', due: { date: '2026-12-03', datetime: '2026-12-03T15:00:00Z' } }]);
  const [it] = (await fetchTodoist('tok', bounds, f)).items;
  assert.equal(it.overdue, true);
  assert.equal(it.group, 'anytime');
  assert.equal(it.time, null);
});

test('Todoist: follows next_cursor', async () => {
  const urls = [];
  const f = async (url) => {
    urls.push(url);
    return url.includes('cursor=c1')
      ? page([{ content: 'B', due: { date: '2026-12-05' } }])
      : page([{ content: 'A', due: { date: '2026-12-05' } }], 'c1');
  };
  const r = await fetchTodoist('tok', bounds, f);
  assert.deepEqual(r.items.map((i) => i.title), ['A', 'B']);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].startsWith('https://api.todoist.com/api/v1/tasks/filter?query='));
});

test('Todoist: sends Bearer token', async () => {
  let seen;
  const f = async (url, opts) => { seen = { url, opts }; return page([]); };
  await fetchTodoist('secret', bounds, f);
  assert.equal(seen.opts.headers.Authorization, 'Bearer secret');
  assert.ok(!seen.url.includes('secret'));
});

test('Todoist: no credentials -> configured false', async () => {
  const r = await fetchTodoist('', bounds, async () => assert.fail('no fetch'));
  assert.deepEqual(r, { name: 'Todoist', configured: false, ok: true, items: [], error: null });
});

test('Todoist: HTTP 401 -> ok false', async () => {
  const r = await fetchTodoist('tok', bounds, async () => ({ ok: false, status: 401 }));
  assert.equal(r.ok, false);
  assert.equal(r.configured, true);
  assert.equal(r.error, 'HTTP 401');
});

test('Todoist: network error becomes ok false', async () => {
  const r = await fetchTodoist('tok', bounds, async () => { throw new Error('boom'); });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Network error');
});

test('Todoist: network error does not leak the token', async () => {
  const r = await fetchTodoist('sekrit-token', bounds, async (url, opts) => {
    throw new Error(`failed ${url} ${JSON.stringify(opts)}`);
  });
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes('sekrit-token'));
});

test('Todoist: floating morning time is Eastern wall time', async () => {
  const f = async () => page([{ content: 'F', due: { date: '2026-12-05T10:00:00' } }]);
  const [it] = (await fetchTodoist('tok', bounds, f)).items;
  assert.equal(it.start, '2026-12-05T15:00:00.000Z');
  assert.equal(it.time, '10:00 AM');
  assert.equal(it.group, 'morning');
  assert.equal(it.allDay, false);
});

test('Todoist: floating afternoon time groups as afternoon', async () => {
  const f = async () => page([{ content: 'F', due: { date: '2026-12-05T14:00:00' } }]);
  const [it] = (await fetchTodoist('tok', bounds, f)).items;
  assert.equal(it.time, '2:00 PM');
  assert.equal(it.group, 'afternoon');
});
