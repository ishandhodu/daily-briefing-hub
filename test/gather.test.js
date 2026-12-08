import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherToday } from '../lib/gather.js';

const NOW = new Date('2026-12-05T15:00:00Z');
const ics = (summary) => `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//t//t//EN
BEGIN:VEVENT
UID:${summary}@t
DTSTAMP:20261201T000000Z
DTSTART:20261205T150000Z
DTEND:20261205T160000Z
SUMMARY:${summary}
END:VEVENT
END:VCALENDAR`;

function router(overrides = {}) {
  const calls = [];
  const f = async (url) => {
    const u = String(url);
    calls.push(u);
    const host = new URL(u).host;
    if (overrides[host]) return overrides[host]();
    if (host === 'api.todoist.com') {
      return { ok: true, status: 200, json: async () => ({ results: [{ content: 'Read case', due: { date: '2026-12-05' } }], next_cursor: null }) };
    }
    if (host === 'api.trello.com' && new URL(u).pathname === '/1/members/me/boards') {
      return { ok: true, status: 200, json: async () => [{ id: 'b1' }] };
    }
    if (host === 'api.trello.com') {
      return { ok: true, status: 200, json: async () => [{ name: 'Card', due: '2026-12-05T16:00:00Z', dueComplete: false }] };
    }
    return { ok: true, status: 200, text: async () => ics(host) };
  };
  f.calls = calls;
  return f;
}

const allEnv = {
  TODOIST_TOKEN: 't', TRELLO_KEY: 'k', TRELLO_TOKEN: 'tt',
  CANVAS_ICS_URL: 'https://canvas.example/feeds/calendars/user_a.ics',
  GCAL_PERSONAL_ICS_URL: 'https://gp.example/a.ics',
  GCAL_BUSINESS_ICS_URL: 'https://gb.example/a.ics',
  OUTLOOK_ICS_URL: 'https://ol.example/a.ics',
};

test('gatherToday runs every configured source', async () => {
  const r = await gatherToday(allEnv, NOW, router());
  assert.deepEqual(r.sources.map((s) => s.name), ['Todoist', 'Trello', 'Canvas', 'Canvas announcements', 'Google (personal)', 'Google (business)', 'Outlook', 'Gmail']);
  assert.deepEqual(r.items.map((i) => i.id), ['td1', 'tr1', 'cv1', 'gp1', 'gb1', 'ol1']);
  assert.equal(r.items.find((i) => i.id === 'cv1').kind, 'assignment');
  assert.equal(r.items.find((i) => i.id === 'gp1').kind, 'event');
  assert.deepEqual(r.school.assignments.map((a) => a.title), ['canvas.example']);
  assert.deepEqual(r.school.announcements, []);
  for (const s of r.sources) {
    assert.deepEqual(Object.keys(s).sort(), ['configured', 'error', 'name', 'ok']);
    assert.equal(s.ok, true);
  }
});

test('a source that never resolves is reported failed after the timeout', async () => {
  const f = router({ 'api.trello.com': () => new Promise(() => {}) });
  const r = await gatherToday(allEnv, NOW, f, 50);
  const trello = r.sources.find((s) => s.name === 'Trello');
  assert.equal(trello.ok, false);
  assert.equal(trello.error, 'Timed out');
  assert.equal(r.items.some((i) => i.id.startsWith('tr')), false);
  assert.equal(r.items.some((i) => i.id === 'td1'), true);
});

test('unset env vars are not configured', async () => {
  const f = router();
  const r = await gatherToday({ TODOIST_TOKEN: 't' }, NOW, f);
  assert.equal(r.sources[0].configured, true);
  for (const s of r.sources.slice(1)) assert.equal(s.configured, false);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(r.items.map((i) => i.id), ['td1']);
});

test('a fetcher that unexpectedly rejects becomes a failed source', async () => {
  const env = { ...allEnv, get TODOIST_TOKEN() { throw new Error('boom'); } };
  const r = await gatherToday(env, NOW, router());
  const todoist = r.sources.find((s) => s.name === 'Todoist');
  assert.deepEqual(todoist, { name: 'Todoist', configured: true, ok: false, error: 'Network error' });
  assert.equal(r.items.some((i) => i.id === 'tr1'), true);
});

test('Gmail emails get em ids and stay out of items', async () => {
  const client = {
    on() {}, async connect() {}, async logout() {},
    async getMailboxLock() { return { release() {} }; },
    async search() { return [7]; },
    async fetchAll(range, q) {
      if (q.bodyParts) return [{ uid: 7, bodyParts: new Map([['1', Buffer.from('hi')]]) }];
      return [{ uid: 7, envelope: { from: [{ name: 'Lee' }], subject: 'Hello' }, internalDate: new Date('2026-12-05T14:00:00Z'), flags: new Set(), bodyStructure: { type: 'text/plain' } }];
    },
  };
  const r = await gatherToday({ GMAIL_USER: 'u', GMAIL_APP_PASSWORD: 'p' }, NOW, router(), 8000, () => client);
  assert.deepEqual(r.emails.map((e) => [e.id, e.subject, e.snippet]), [['em1', 'Hello', 'hi']]);
  assert.deepEqual(r.items, []);
  assert.equal(r.sources.find((s) => s.name === 'Gmail').ok, true);
});

test('a Gmail login that never finishes times out without blocking the rest', async () => {
  const client = { on() {}, connect: () => new Promise(() => {}), async logout() {} };
  const r = await gatherToday({ TODOIST_TOKEN: 't', GMAIL_USER: 'u', GMAIL_APP_PASSWORD: 'p' }, NOW, router(), 50, () => client);
  assert.deepEqual(r.sources.find((s) => s.name === 'Gmail'), { name: 'Gmail', configured: true, ok: false, error: 'Timed out' });
  assert.deepEqual(r.items.map((i) => i.id), ['td1']);
  assert.deepEqual(r.emails, []);
});
