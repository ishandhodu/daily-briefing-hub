import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBriefingHandler, dailyLimit, inputHash } from '../api/briefing.js';

function fakeRes() {
  const res = { code: 200, body: undefined, headers: {} };
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}
const SOURCES = [{ name: 'Todoist', configured: true, ok: true }];
const NO_SCHOOL = { assignments: [] };
const item = (id, title, extra = {}) => ({ id, title, source: 'Todoist', group: 'anytime', time: null, start: null, overdue: false, ...extra });
const OWNER = { id: 'u1', email: 'owner@example.com', name: 'Owner', image: null };
const ENV = { OPENROUTER_API_KEY: 'k', OWNER_EMAILS: 'owner@example.com' };

// Briefs saved in memory, keyed by person and day, like vex_briefing.
function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async getBrief(userId, day) { return rows.get(`${userId}|${day}`) ?? null; },
    async putBrief(userId, day, row) { rows.set(`${userId}|${day}`, structuredClone(row)); },
    usage: new Map(),
    async claimModelCall(userId, day, limit) {
      const key = `${userId}|${day}`;
      const n = this.usage.get(key) ?? 0;
      if (n >= limit) return null;
      this.usage.set(key, n + 1);
      return n + 1;
    },
  };
}

function setup({ items = [item('td1', 'Write essay')], emails, ask, gather, env = ENV, user = OWNER, store = memoryStore(), when = '2026-12-05T15:00:00Z', tokens = {} } = {}) {
  const calls = { gather: 0, ask: 0, getUser: 0, envs: [] };
  const handler = makeBriefingHandler({
    gather: gather || (async (e) => { calls.gather++; calls.envs.push(e); return { items, emails, sources: SOURCES }; }),
    ask: ask || (async () => { calls.ask++; return JSON.stringify({ offTopic: false, note: 'hi', entries: [{ ids: ['td1'], title: 'Write essay' }] }); }),
    env,
    now: () => new Date(when),
    getUser: async () => { calls.getUser++; return user; },
    getStore: () => store,
    getConnections: () => ({ tokens: async () => tokens }),
  });
  return { handler, calls, store };
}
const run = async (handler, body, method = 'POST') => {
  const res = fakeRes();
  await handler({ method, body, headers: {} }, res);
  return res;
};

test('briefing: non-POST gives 405', async () => {
  const res = await run(setup().handler, {}, 'GET');
  assert.deepEqual([res.code, res.body], [405, { error: 'Use POST' }]);
});

test('briefing: signed out gives 401 and never calls gather', async () => {
  const { handler, calls } = setup({ user: null });
  const res = await run(handler, { question: 'q' });
  assert.deepEqual([res.code, res.body], [401, { error: 'Sign in again.' }]);
  assert.equal(calls.gather, 0);
});

test('briefing: a failed session lookup gives a plain 500', async (t) => {
  t.mock.method(console, 'error', () => {});
  const handler = makeBriefingHandler({
    gather: async () => { throw new Error('should not run'); }, ask: async () => '', env: ENV, now: () => new Date(),
    getUser: async () => { throw new Error('connect ECONNREFUSED db.internal:5432'); }, getStore: () => memoryStore(),
  });
  const res = await run(handler, { question: 'q' });
  assert.deepEqual([res.code, res.body], [500, { error: "Couldn't build today's briefing." }]);
});

test('briefing: blank or too-long question gives 400', async () => {
  const { handler } = setup();
  let res = await run(handler, { question: '   ' });
  assert.deepEqual([res.code, res.body], [400, { error: 'Type a question or use the default.' }]);
  res = await run(handler, {});
  assert.equal(res.code, 400);
  res = await run(handler, { question: 'a'.repeat(501) });
  assert.deepEqual([res.code, res.body], [400, { error: 'Keep the question under 500 characters.' }]);
  res = await run(handler, { question: 'a'.repeat(500) });
  assert.equal(res.code, 200);
});

test('briefing: string body is parsed', async () => {
  const res = await run(setup().handler, JSON.stringify({ question: 'q' }));
  assert.equal(res.body.status, 'ok');
});

test('briefing: no items gives empty without calling the model', async () => {
  const { handler, calls } = setup({ items: [] });
  const res = await run(handler, { question: 'q' });
  assert.deepEqual(res.body, { status: 'empty', message: 'Nothing due or scheduled today.', sources: SOURCES, school: NO_SCHOOL, projects: null });
  assert.equal(res.code, 200);
  assert.equal(calls.ask, 0);
});

test('briefing: off-topic returns the note', async () => {
  const { handler } = setup({ ask: async () => JSON.stringify({ offTopic: true, note: 'Ask about today.' }) });
  const res = await run(handler, { question: 'weather?' });
  assert.deepEqual(res.body, { status: 'offtopic', message: 'Ask about today.', sources: SOURCES, school: NO_SCHOOL, projects: null });
});

test('briefing: off-topic with an empty note uses the default message', async () => {
  const { handler } = setup({ ask: async () => JSON.stringify({ offTopic: true }) });
  const res = await run(handler, { question: 'weather?' });
  assert.equal(res.body.message, 'I only answer questions about your day.');
});

test('briefing: ok returns note, entries, sources', async () => {
  const { handler, calls } = setup();
  const res = await run(handler, { question: ' q ' });
  assert.equal(res.code, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.note, 'hi');
  assert.equal(res.body.entries[0].title, 'Write essay');
  assert.deepEqual(res.body.sources, SOURCES);
  assert.equal(calls.gather, 1);
  assert.equal(calls.ask, 1);
});

const quiet = (t) => t.mock.method(console, 'error', () => {});

const modelErrorBody = {
  status: 'model_error',
  message: "Couldn't build today's briefing. Here is the raw list:",
};
test('briefing: model_error when ask throws', async (t) => {
  quiet(t);
  const { handler } = setup({ ask: async () => { throw new Error('Model HTTP 500'); } });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.code, 200);
  assert.equal(res.body.status, modelErrorBody.status);
  assert.equal(res.body.message, modelErrorBody.message);
  assert.equal(res.body.entries[0].title, 'Write essay');
  assert.deepEqual(res.body.sources, SOURCES);
});

test('briefing: model_error when OPENROUTER_API_KEY unset (no model call)', async () => {
  const { handler, calls } = setup({ env: { OWNER_EMAILS: 'owner@example.com' } });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(calls.ask, 0);
});

test('briefing: model_error when reply is unparseable', async (t) => {
  quiet(t);
  const { handler } = setup({ ask: async () => 'not json' });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(res.body.entries.length, 1);
});

test('briefing: model_error when reply has zero usable entries but items exist', async () => {
  const { handler } = setup({ ask: async () => JSON.stringify({ offTopic: false, filtered: true, note: 'x', entries: [{ ids: ['zz9'] }] }) });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(res.body.entries[0].title, 'Write essay');
});

test('briefing: unexpected exception gives generic 500 with no details', async (t) => {
  quiet(t);
  const { handler } = setup({ gather: async () => { throw new Error('secret-token-123 at /var/x'); } });
  const res = await run(handler, { question: 'q' });
  assert.deepEqual([res.code, res.body], [500, { error: "Couldn't build today's briefing." }]);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});

test('briefing: logs only the error message, never keys or bodies', async (t) => {
  const log = quiet(t);
  const { handler } = setup({ ask: async () => { throw new Error('Model HTTP 500'); } });
  await run(handler, { question: 'secret question' });
  const { handler: h2 } = setup({ gather: async () => { throw new Error('gather blew up'); } });
  await run(h2, { question: 'q' });
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [
    ['briefing: model failed:', 'Model HTTP 500'],
    ['briefing: unexpected error:', 'gather blew up'],
  ]);
});

test('briefing: exports maxDuration 60', async () => {
  const mod = await import('../api/briefing.js');
  assert.deepEqual(mod.config, { maxDuration: 60 });
});

const email = (id, subject, category = 'primary') => ({ id, source: 'Gmail', from: 'Prof. Lee', subject, snippet: 's', time: '9:00 AM', unread: true, category });
const line = (subject) => ({ from: 'Prof. Lee', subject, time: '9:00 AM', unread: true, account: 'gmail' });

test('briefing: email-only day still asks the model and returns the summary', async () => {
  const { handler, calls } = setup({
    items: [],
    emails: [email('em1', 'Memo feedback')],
    ask: async () => JSON.stringify({ offTopic: false, filtered: true, note: '', entries: [], email: { summary: 'Lee wants the memo.', sections: { em1: 'action' } } }),
  });
  const res = await run(handler, { question: 'Summarize my emails' });
  assert.equal(res.body.status, 'ok');
  assert.deepEqual(res.body.entries, []);
  assert.equal(res.body.email.summary, 'Lee wants the memo.');
  assert.deepEqual(res.body.email.sections, [{ key: 'action', title: 'Action items', folded: false, emails: [line('Memo feedback')] }]);
  assert.equal(calls.gather, 1);
});

test('briefing: model failure still splits real mail from spam', async (t) => {
  quiet(t);
  const { handler } = setup({ emails: [email('em1', 'Memo feedback'), email('em2', 'Sale', 'promotions')], ask: async () => { throw new Error('Model HTTP 500'); } });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.deepEqual(res.body.email, { summary: '', sections: [
    { key: 'spam', title: 'Spam and irrelevant', folded: true, emails: [line('Sale')] },
    { key: 'unsorted', title: 'Unsorted', folded: false, emails: [line('Memo feedback')] },
  ] });
});

test('briefing: emails but no summary and no entries falls back to the sorted list', async () => {
  const { handler } = setup({
    items: [],
    emails: [email('em1', 'Memo feedback')],
    ask: async () => JSON.stringify({ offTopic: false, note: '', entries: [] }),
  });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(res.body.email.sections[0].emails.length, 1);
});

test('briefing: only promotions and nothing due skips the model', async () => {
  const { handler, calls } = setup({ items: [], emails: [email('em1', 'Sale', 'promotions')] });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'ok');
  assert.equal(calls.ask, 0);
  assert.deepEqual(res.body.email.sections.map((s) => s.key), ['spam']);
});

test('briefing: the School list rides along on every status', async (t) => {
  quiet(t);
  const school = { assignments: [{ title: 'Essay', course: 'OIM3690', due: '2026-12-08T04:59:00.000Z', dueLabel: 'Mon, Dec 7, 11:59 PM', allDay: false }] };
  const withSchool = (items) => async () => ({ items, emails: [], sources: SOURCES, school });
  const empty = await run(setup({ gather: withSchool([]) }).handler, { question: 'q' });
  assert.equal(empty.body.status, 'empty');
  assert.deepEqual(empty.body.school, school);
  const ok = await run(setup({ gather: withSchool([item('td1', 'Write essay')]) }).handler, { question: 'q' });
  assert.equal(ok.body.status, 'ok');
  assert.deepEqual(ok.body.school, school);
  const failed = await run(setup({ gather: withSchool([item('td1', 'Write essay')]), ask: async () => { throw new Error('x'); } }).handler, { question: 'q' });
  assert.equal(failed.body.status, 'model_error');
  assert.deepEqual(failed.body.school, school);
});

test('briefing: opening again the same day returns the saved brief without gathering', async () => {
  const { handler, calls, store } = setup();
  const first = await run(handler, { question: 'q' });
  assert.equal(first.body.status, 'ok');
  assert.deepEqual([...store.rows.keys()], ['u1|2026-12-05']);
  assert.equal(store.rows.get('u1|2026-12-05').modelCalls, 1);
  const again = await run(handler, { question: 'q' });
  assert.deepEqual(again.body, first.body);
  assert.deepEqual([calls.gather, calls.ask], [1, 1]);
});

test('briefing: a brief saved before the tools were connected is rebuilt on open', async () => {
  const store = memoryStore();
  const off = [{ name: 'Todoist', configured: false, ok: false }];
  // Earlier today: not on the owner list yet, so the brief was built with no tools.
  const before = setup({ store, env: { ...ENV, OWNER_EMAILS: '' }, gather: async () => ({ items: [], sources: off }) });
  assert.equal((await run(before.handler, { question: 'q' })).body.message, 'No tools connected yet.');
  // Now on the list: opening VEX builds a real brief without needing Refresh.
  const { handler, calls } = setup({ store });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'ok');
  assert.deepEqual([calls.gather, calls.ask], [1, 1]);
  // Saved with tools now, so the next open uses the saved copy.
  await run(handler, { question: 'q' });
  assert.equal(calls.gather, 1);
});

test('briefing: without tools, the saved empty brief is reused on open', async () => {
  const store = memoryStore();
  const stranger = { id: 'u2', email: 'someone@example.com', name: 'S', image: null };
  const off = [{ name: 'Todoist', configured: false, ok: false }];
  const { handler, calls } = setup({ store, user: stranger, gather: async () => { calls.gather++; return { items: [], sources: off }; } });
  await run(handler, { question: 'q' });
  await run(handler, { question: 'q' });
  assert.equal(calls.gather, 1);
});

test('briefing: a new day builds a new brief', async () => {
  const store = memoryStore();
  await run(setup({ store }).handler, { question: 'q' });
  const next = setup({ store, when: '2026-12-06T15:00:00Z' });
  await run(next.handler, { question: 'q' });
  assert.equal(next.calls.gather, 1);
  assert.deepEqual([...store.rows.keys()].sort(), ['u1|2026-12-05', 'u1|2026-12-06']);
});

test('briefing: refresh with unchanged items reuses the summary but sends fresh sources', async () => {
  const store = memoryStore();
  await run(setup({ store }).handler, { question: 'q' });
  const failing = [{ name: 'Todoist', configured: true, ok: false, error: 'Timed out' }];
  let n = 0;
  const { handler } = setup({
    store,
    gather: async () => ({ items: [item('td1', 'Write essay')], sources: n++ ? SOURCES : failing }),
    ask: async () => { throw new Error('model should not be called'); },
  });
  const res = await run(handler, { question: 'q', refresh: true });
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.note, 'hi');
  assert.deepEqual(res.body.sources, failing);
  assert.equal(store.rows.get('u1|2026-12-05').modelCalls, 1);
});

test('briefing: refresh with changed items asks the model again', async () => {
  const store = memoryStore();
  await run(setup({ store }).handler, { question: 'q' });
  const { handler, calls } = setup({ store, items: [item('td1', 'Write essay'), item('td2', 'Call home')] });
  const res = await run(handler, JSON.stringify({ question: 'q', refresh: true }));
  assert.equal(res.body.status, 'ok');
  assert.equal(calls.ask, 1);
  assert.equal(store.rows.get('u1|2026-12-05').modelCalls, 2);
});

test('briefing: a saved model error is retried on refresh even when nothing changed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const store = memoryStore();
  await run(setup({ store, ask: async () => { throw new Error('Model HTTP 500'); } }).handler, { question: 'q' });
  assert.equal(store.rows.get('u1|2026-12-05').payload.status, 'model_error');
  const { handler, calls } = setup({ store });
  const res = await run(handler, { question: 'q', refresh: true });
  assert.equal(res.body.status, 'ok');
  assert.equal(calls.ask, 1);
  assert.equal(store.rows.get('u1|2026-12-05').modelCalls, 2);
});

test('briefing: the daily cap stops model calls and returns the raw list', async () => {
  const store = memoryStore();
  const env = { ...ENV, BRIEF_DAILY_LIMIT: '2' };
  let n = 0;
  const changing = async () => ({ items: [item('td1', `Task ${n++}`)], sources: SOURCES });
  const { handler, calls } = setup({ store, env, gather: changing, ask: async () => { calls.ask++; return JSON.stringify({ offTopic: false, note: 'hi', entries: [{ ids: ['td1'] }] }); } });
  for (let i = 0; i < 2; i++) assert.equal((await run(handler, { question: 'q', refresh: true })).body.status, 'ok');
  const capped = await run(handler, { question: 'q', refresh: true });
  assert.equal(calls.ask, 2);
  assert.equal(capped.body.status, 'model_error');
  assert.equal(capped.body.message, "You've reached today's limit for new briefs. Here is the raw list:");
  assert.equal(capped.body.entries[0].title, 'Task 2');
  assert.equal(store.rows.get('u1|2026-12-05').modelCalls, 2);
});

test('briefing: people not in OWNER_EMAILS get no server tools', async () => {
  const stranger = { id: 'u2', email: 'someone@example.com', name: 'S', image: null };
  const { handler, calls } = setup({ user: stranger, env: { ...ENV, TODOIST_TOKEN: 'secret', GMAIL_APP_PASSWORD: 'secret' } });
  await run(handler, { question: 'q' });
  assert.deepEqual(calls.envs, [{ OPENROUTER_API_KEY: 'k' }]);
  const owner = setup({ env: { ...ENV, TODOIST_TOKEN: 'secret' } });
  await run(owner.handler, { question: 'q' });
  assert.equal(owner.calls.envs[0].TODOIST_TOKEN, 'secret');
});

test('briefing: someone who connected Todoist gets their own token, and an empty saved brief is rebuilt', async () => {
  const store = memoryStore();
  const stranger = { id: 'u2', email: 'someone@example.com', name: 'S', image: null };
  const off = [{ name: 'Todoist', configured: false, ok: false }];
  await run(setup({ store, user: stranger, gather: async () => ({ items: [], sources: off }) }).handler, { question: 'q' });
  const { handler, calls } = setup({ store, user: stranger, tokens: { todoist: 'their-token' }, env: { ...ENV, TODOIST_TOKEN: 'site-token' } });
  const res = await run(handler, { question: 'q' });
  assert.equal(res.body.status, 'ok');
  assert.deepEqual(calls.envs, [{ OPENROUTER_API_KEY: 'k', TODOIST_TOKEN: 'their-token' }]);
});

test('briefing: with no tools connected the empty brief says so', async () => {
  const off = [{ name: 'Todoist', configured: false, ok: false }];
  const { handler } = setup({ gather: async () => ({ items: [], sources: off }) });
  const res = await run(handler, { question: 'q' });
  assert.deepEqual(res.body, { status: 'empty', message: 'No tools connected yet.', sources: off, school: NO_SCHOOL, projects: null });
});

test('briefing: a failed save still returns the brief', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const store = { getBrief: async () => null, putBrief: async () => { throw new Error('db write failed'); }, claimModelCall: async () => 1 };
  const res = await run(setup({ store }).handler, { question: 'q' });
  assert.equal(res.body.status, 'ok');
  assert.deepEqual(log.mock.calls[0].arguments, ['briefing: save failed:', 'db write failed']);
});

test('dailyLimit defaults to 10 and accepts whole numbers from 0', () => {
  assert.equal(dailyLimit({}), 10);
  assert.equal(dailyLimit({ BRIEF_DAILY_LIMIT: '' }), 10);
  assert.equal(dailyLimit({ BRIEF_DAILY_LIMIT: 'lots' }), 10);
  assert.equal(dailyLimit({ BRIEF_DAILY_LIMIT: '-1' }), 10);
  assert.equal(dailyLimit({ BRIEF_DAILY_LIMIT: '3' }), 3);
  assert.equal(dailyLimit({ BRIEF_DAILY_LIMIT: '0' }), 0);
});

test('inputHash changes with the items and emails', () => {
  const a = inputHash('q', [item('td1', 'A')], []);
  assert.equal(a, inputHash('q', [item('td1', 'A')], []));
  assert.notEqual(a, inputHash('q', [item('td1', 'B')], []));
  assert.notEqual(a, inputHash('q', [item('td1', 'A')], [{ id: 'em1' }]));
});
