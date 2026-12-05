import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askModel, parseModelReply, rawEntries } from '../lib/model.js';
import { buildPrompt } from '../lib/prompt.js';

const item = (id, source, o = {}) => ({
  id, source, kind: 'task', title: id, start: null, end: null, allDay: true, overdue: false, group: 'anytime', time: null, ...o,
});
const items = [
  item('td1', 'Todoist', { title: 'Case memo', start: '2026-12-05T16:00:00.000Z', allDay: false, group: 'morning', time: '11:00 AM' }),
  item('cv1', 'Canvas', { kind: 'assignment', title: 'Case memo', start: '2026-12-05T15:00:00.000Z', allDay: false, group: 'morning', time: '10:00 AM', overdue: true }),
  item('gp1', 'Google (personal)', { kind: 'event', start: '2026-12-05T20:00:00.000Z', allDay: false, group: 'afternoon', time: '3:00 PM' }),
  item('ol1', 'Outlook', { kind: 'event', start: '2026-12-06T01:00:00.000Z', allDay: false, group: 'evening', time: '8:00 PM' }),
  item('tr1', 'Trello'),
];
const reply = (entries, extra = {}) => JSON.stringify({ offTopic: false, note: '', entries, ...extra });

test('parses fenced JSON', () => {
  const text = 'Here you go\n```json\n' + reply([{ ids: ['td1'], title: 'X', group: 'morning', flag: null }]) + '\n```';
  const r = parseModelReply(text, items);
  assert.equal(r.offTopic, false);
  assert.equal(r.entries.length, 1);
});

test('drops unknown ids', () => {
  const r = parseModelReply(reply([
    { ids: ['zz9'], title: 'Ghost', group: 'morning', flag: null },
    { ids: ['cv1', 'td1'], title: 'Case memo', group: 'morning', flag: 'Do it' },
  ]), items);
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.entries[0], {
    title: 'Case memo', group: 'morning', time: '10:00 AM', sources: ['Canvas', 'Todoist'], flag: 'Do it', overdue: true,
  });
});

test('invalid group falls back to the item own group', () => {
  const r = parseModelReply(reply([{ ids: ['gp1'], title: 'Meet', group: 'noon', flag: null }]), items);
  assert.equal(r.entries[0].group, 'afternoon');
  assert.equal(r.entries[0].flag, null);
  assert.equal(r.entries[0].overdue, false);
});

test('entries sort by group order then start time', () => {
  const r = parseModelReply(reply([
    { ids: ['tr1'], title: 'any', group: 'anytime', flag: null },
    { ids: ['ol1'], title: 'eve', group: 'evening', flag: null },
    { ids: ['td1'], title: 'late morning', group: 'morning', flag: null },
    { ids: ['gp1'], title: 'aft', group: 'afternoon', flag: null },
    { ids: ['cv1'], title: 'early morning', group: 'morning', flag: null },
  ]), items);
  assert.deepEqual(r.entries.map((e) => e.title), ['early morning', 'late morning', 'aft', 'eve', 'any']);
});

test('off-topic reply has no entries', () => {
  const r = parseModelReply(reply([], { offTopic: true, note: 'I only answer questions about your day.' }), items);
  assert.deepEqual(r, { offTopic: true, note: 'I only answer questions about your day.', entries: [] });
});

test('throws on unparseable reply', () => {
  assert.throws(() => parseModelReply("Sorry, I can't help", items), { message: 'Unreadable model reply' });
});

test('rawEntries makes one entry per item', () => {
  const r = rawEntries(items);
  assert.equal(r.length, 5);
  assert.deepEqual(r.find((e) => e.title === 'tr1'), { title: 'tr1', group: 'anytime', time: null, sources: ['Trello'], flag: null, overdue: false });
});

const okJson = (data) => async () => ({ ok: true, status: 200, json: async () => data });

test('askModel reads output_text', async () => {
  let seen;
  const f = async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200, json: async () => ({ output_text: 'hello' }) }; };
  assert.equal(await askModel({ instructions: 'i', input: 'q' }, 'key', f), 'hello');
  assert.equal(seen.url, 'https://openrouter.ai/api/v1/responses');
  assert.equal(seen.opts.method, 'POST');
  assert.equal(seen.opts.headers.Authorization, 'Bearer key');
  assert.equal(seen.opts.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(seen.opts.body), {
    model: 'deepseek/deepseek-v4.1-flash-1017',
    input: [{ role: 'system', content: 'i' }, { role: 'user', content: 'q' }],
  });
});

test('askModel reads nested output content', async () => {
  const data = { output: [{ content: [{ text: 'a' }, { text: 'b' }] }, { content: [{ text: 'c' }] }] };
  assert.equal(await askModel({ instructions: 'i', input: 'q' }, 'k', okJson(data)), 'abc');
});

test('askModel throws on HTTP error', async () => {
  const f = async () => ({ ok: false, status: 502, json: async () => ({}) });
  await assert.rejects(askModel({ instructions: 'i', input: 'q' }, 'k', f), { message: 'Model HTTP 502' });
});

test('buildPrompt instructions contain the today-only, off-topic, no-invented-items, merge and flag rules', () => {
  const { instructions, input } = buildPrompt('What is on?', items, '2026-12-05');
  for (const phrase of [
    'Only answer about today.',
    'I only answer about today. Here is today\'s list.',
    'set offTopic to true',
    'I only answer questions about your day.',
    'Never add an entry that has no ids, and never invent times, people or places.',
    'return one entry listing all of their ids',
    'set that meeting\'s flag to a short note',
    'Reply with JSON only, no other text',
  ]) assert.ok(instructions.includes(phrase), phrase);
  const parsed = JSON.parse(input);
  assert.equal(parsed.today, '2026-12-05');
  assert.equal(parsed.question, 'What is on?');
  assert.deepEqual(Object.keys(parsed.items[0]), ['id', 'source', 'kind', 'title', 'time', 'group', 'overdue']);
});
