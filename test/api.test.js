import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPassword } from '../lib/auth.js';
import login from '../api/login.js';
import { makeBriefingHandler } from '../api/briefing.js';

function fakeRes() {
  const res = { code: 200, body: undefined, headers: {} };
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}
const post = (body) => ({ method: 'POST', body });
const SOURCES = [{ name: 'Todoist', configured: true, ok: true }];
const NO_SCHOOL = { assignments: [], announcements: [] };
const item = (id, title, extra = {}) => ({ id, title, source: 'Todoist', group: 'anytime', time: null, start: null, overdue: false, ...extra });

function setup({ items = [item('td1', 'Write essay')], emails, ask, gather, env = { APP_PASSWORD: 'pw', OPENROUTER_API_KEY: 'k' } } = {}) {
  const calls = { gather: 0, ask: 0 };
  const handler = makeBriefingHandler({
    gather: gather || (async () => { calls.gather++; return { items, emails, sources: SOURCES }; }),
    ask: ask || (async () => { calls.ask++; return JSON.stringify({ offTopic: false, note: 'hi', entries: [{ ids: ['td1'], title: 'Write essay' }] }); }),
    env,
    now: () => new Date('2026-12-05T15:00:00Z'),
  });
  return { handler, calls };
}
const run = async (handler, body, method = 'POST') => {
  const res = fakeRes();
  await handler({ method, body }, res);
  return res;
};

test('checkPassword matches, mismatches, and rejects empty expected', () => {
  assert.equal(checkPassword('pw', 'pw'), true);
  assert.equal(checkPassword('nope', 'pw'), false);
  assert.equal(checkPassword('', ''), false);
  assert.equal(checkPassword('anything', undefined), false);
  assert.equal(checkPassword(undefined, 'pw'), false);
});

test('login: ok, wrong, empty APP_PASSWORD, non-POST', async () => {
  const old = process.env.APP_PASSWORD;
  try {
    process.env.APP_PASSWORD = 'pw';
    let res = fakeRes(); await login(post({ password: 'pw' }), res);
    assert.deepEqual([res.code, res.body], [200, { ok: true }]);
    res = fakeRes(); await login(post({ password: 'x' }), res);
    assert.deepEqual([res.code, res.body], [401, { error: 'Wrong password.' }]);
    res = fakeRes(); await login(post(JSON.stringify({ password: 'pw' })), res);
    assert.equal(res.code, 200);
    res = fakeRes(); await login({ method: 'POST' }, res);
    assert.equal(res.code, 401);
    res = fakeRes(); await login({ method: 'GET' }, res);
    assert.deepEqual([res.code, res.body], [405, { error: 'Use POST' }]);
    process.env.APP_PASSWORD = '';
    res = fakeRes(); await login(post({ password: '' }), res);
    assert.equal(res.code, 401);
  } finally {
    if (old === undefined) delete process.env.APP_PASSWORD; else process.env.APP_PASSWORD = old;
  }
});

test('briefing: non-POST gives 405', async () => {
  const res = await run(setup().handler, {}, 'GET');
  assert.deepEqual([res.code, res.body], [405, { error: 'Use POST' }]);
});

test('briefing: wrong password gives 401 and never calls gather', async () => {
  const { handler, calls } = setup();
  const res = await run(handler, { password: 'bad', question: 'q' });
  assert.deepEqual([res.code, res.body], [401, { error: 'Wrong password.' }]);
  assert.equal(calls.gather, 0);
});

test('briefing: empty APP_PASSWORD rejects every password', async () => {
  const { handler, calls } = setup({ env: { APP_PASSWORD: '' } });
  for (const password of ['', 'x', undefined]) {
    const res = await run(handler, { password, question: 'q' });
    assert.equal(res.code, 401);
  }
  assert.equal(calls.gather, 0);
});

test('briefing: blank or too-long question gives 400', async () => {
  const { handler } = setup();
  let res = await run(handler, { password: 'pw', question: '   ' });
  assert.deepEqual([res.code, res.body], [400, { error: 'Type a question or use the default.' }]);
  res = await run(handler, { password: 'pw' });
  assert.equal(res.code, 400);
  res = await run(handler, { password: 'pw', question: 'a'.repeat(501) });
  assert.deepEqual([res.code, res.body], [400, { error: 'Keep the question under 500 characters.' }]);
  res = await run(handler, { password: 'pw', question: 'a'.repeat(500) });
  assert.equal(res.code, 200);
});

test('briefing: string body is parsed', async () => {
  const res = await run(setup().handler, JSON.stringify({ password: 'pw', question: 'q' }));
  assert.equal(res.body.status, 'ok');
});

test('briefing: no items gives empty without calling the model', async () => {
  const { handler, calls } = setup({ items: [] });
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.deepEqual(res.body, { status: 'empty', message: 'Nothing due or scheduled today.', sources: SOURCES, school: NO_SCHOOL, projects: null });
  assert.equal(res.code, 200);
  assert.equal(calls.ask, 0);
});

test('briefing: off-topic returns the note', async () => {
  const { handler } = setup({ ask: async () => JSON.stringify({ offTopic: true, note: 'Ask about today.' }) });
  const res = await run(handler, { password: 'pw', question: 'weather?' });
  assert.deepEqual(res.body, { status: 'offtopic', message: 'Ask about today.', sources: SOURCES, school: NO_SCHOOL, projects: null });
});

test('briefing: off-topic with an empty note uses the default message', async () => {
  const { handler } = setup({ ask: async () => JSON.stringify({ offTopic: true }) });
  const res = await run(handler, { password: 'pw', question: 'weather?' });
  assert.equal(res.body.message, 'I only answer questions about your day.');
});

test('briefing: ok returns note, entries, sources', async () => {
  const { handler, calls } = setup();
  const res = await run(handler, { password: 'pw', question: ' q ' });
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
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.equal(res.code, 200);
  assert.equal(res.body.status, modelErrorBody.status);
  assert.equal(res.body.message, modelErrorBody.message);
  assert.equal(res.body.entries[0].title, 'Write essay');
  assert.deepEqual(res.body.sources, SOURCES);
});

test('briefing: model_error when OPENROUTER_API_KEY unset (no model call)', async () => {
  const { handler, calls } = setup({ env: { APP_PASSWORD: 'pw' } });
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(calls.ask, 0);
});

test('briefing: model_error when reply is unparseable', async (t) => {
  quiet(t);
  const { handler } = setup({ ask: async () => 'not json' });
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(res.body.entries.length, 1);
});

test('briefing: model_error when reply has zero usable entries but items exist', async () => {
  const { handler } = setup({ ask: async () => JSON.stringify({ offTopic: false, filtered: true, note: 'x', entries: [{ ids: ['zz9'] }] }) });
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(res.body.entries[0].title, 'Write essay');
});

test('briefing: unexpected exception gives generic 500 with no details', async (t) => {
  quiet(t);
  const { handler } = setup({ gather: async () => { throw new Error('secret-token-123 at /var/x'); } });
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.deepEqual([res.code, res.body], [500, { error: "Couldn't build today's briefing." }]);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});

test('briefing: logs only the error message, never keys, bodies or the password', async (t) => {
  const log = quiet(t);
  const { handler } = setup({ ask: async () => { throw new Error('Model HTTP 500'); } });
  await run(handler, { password: 'pw', question: 'secret question' });
  const { handler: h2 } = setup({ gather: async () => { throw new Error('gather blew up'); } });
  await run(h2, { password: 'pw', question: 'q' });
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
const line = (subject) => ({ from: 'Prof. Lee', subject, time: '9:00 AM', unread: true });

test('briefing: email-only day still asks the model and returns the summary', async () => {
  const { handler, calls } = setup({
    items: [],
    emails: [email('em1', 'Memo feedback')],
    ask: async () => JSON.stringify({ offTopic: false, filtered: true, note: '', entries: [], email: { summary: 'Lee wants the memo.', sections: { em1: 'action' } } }),
  });
  const res = await run(handler, { password: 'pw', question: 'Summarize my emails' });
  assert.equal(res.body.status, 'ok');
  assert.deepEqual(res.body.entries, []);
  assert.equal(res.body.email.summary, 'Lee wants the memo.');
  assert.deepEqual(res.body.email.sections, [{ key: 'action', title: 'Action items', folded: false, emails: [line('Memo feedback')] }]);
  assert.equal(calls.gather, 1);
});

test('briefing: model failure still splits real mail from spam', async (t) => {
  quiet(t);
  const { handler } = setup({ emails: [email('em1', 'Memo feedback'), email('em2', 'Sale', 'promotions')], ask: async () => { throw new Error('Model HTTP 500'); } });
  const res = await run(handler, { password: 'pw', question: 'q' });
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
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.equal(res.body.status, 'model_error');
  assert.equal(res.body.email.sections[0].emails.length, 1);
});

test('briefing: only promotions and nothing due skips the model', async () => {
  const { handler, calls } = setup({ items: [], emails: [email('em1', 'Sale', 'promotions')] });
  const res = await run(handler, { password: 'pw', question: 'q' });
  assert.equal(res.body.status, 'ok');
  assert.equal(calls.ask, 0);
  assert.deepEqual(res.body.email.sections.map((s) => s.key), ['spam']);
});

test('briefing: the School list rides along on every status', async (t) => {
  quiet(t);
  const school = { assignments: [{ title: 'Essay', course: 'OIM3690', due: '2026-12-08T04:59:00.000Z', dueLabel: 'Mon, Dec 7, 11:59 PM', allDay: false }], announcements: [] };
  const withSchool = (items) => async () => ({ items, emails: [], sources: SOURCES, school });
  const empty = await run(setup({ gather: withSchool([]) }).handler, { password: 'pw', question: 'q' });
  assert.equal(empty.body.status, 'empty');
  assert.deepEqual(empty.body.school, school);
  const ok = await run(setup({ gather: withSchool([item('td1', 'Write essay')]) }).handler, { password: 'pw', question: 'q' });
  assert.equal(ok.body.status, 'ok');
  assert.deepEqual(ok.body.school, school);
  const failed = await run(setup({ gather: withSchool([item('td1', 'Write essay')]), ask: async () => { throw new Error('x'); } }).handler, { password: 'pw', question: 'q' });
  assert.equal(failed.body.status, 'model_error');
  assert.deepEqual(failed.body.school, school);
});
