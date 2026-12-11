import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayBounds } from '../lib/today.js';
import { fetchGmail, textPart, snippetFrom, GMAIL_QUERY, MAX_EMAILS, accountOf } from '../lib/sources/gmail.js';

const NOW = new Date('2026-12-05T15:00:00Z'); // 10:00 AM Eastern
const bounds = todayBounds(NOW);
const plain = (encoding = '7bit', charset = 'utf-8') => ({
  type: 'multipart/alternative',
  childNodes: [
    { part: '1', type: 'text/plain', encoding, parameters: { charset } },
    { part: '2', type: 'text/html', encoding, parameters: { charset } },
  ],
});

function msg(uid, { from = { name: 'Prof. Lee', address: 'lee@school.edu' }, subject = `Subject ${uid}`, at = '2026-12-05T13:00:00Z', seen = false, structure = plain(), body = `Body ${uid}`, category } = {}) {
  return { uid, from, subject, at, seen, structure, body, category };
}

// A fake ImapFlow client that serves a fixed inbox and records what it was asked.
function fakeClient(messages, { failConnect, failSearch } = {}) {
  const log = { lock: null, search: null, released: false, loggedOut: false, fetches: [], tabs: [] };
  const byUid = new Map(messages.map((m) => [m.uid, m]));
  const pick = (range) => String(range).split(',').map(Number).map((u) => byUid.get(u)).filter(Boolean);
  const client = {
    on() {},
    async connect() { if (failConnect) throw failConnect; },
    async getMailboxLock(path, opts) {
      log.lock = { path, opts };
      return { release() { log.released = true; } };
    },
    async search(query, opts) {
      if (failSearch) throw failSearch;
      const tab = /category:(\w+)/.exec(query.gmraw);
      if (!tab) { log.search = { query, opts }; return messages.map((m) => m.uid); }
      log.tabs.push(tab[1]);
      return messages.filter((m) => m.category === tab[1]).map((m) => m.uid);
    },
    async fetchAll(range, query, opts) {
      log.fetches.push({ range, query, opts });
      return pick(range).map((m) => {
        if (query.bodyParts) return { uid: m.uid, bodyParts: new Map([[query.bodyParts[0].key, Buffer.from(m.body, 'latin1')]]) };
        return {
          uid: m.uid,
          envelope: { from: m.from ? [m.from] : [], to: m.to || [], subject: m.subject },
          internalDate: new Date(m.at),
          flags: new Set(m.seen ? ['\\Seen'] : []),
          bodyStructure: m.structure,
        };
      });
    },
    async logout() { log.loggedOut = true; },
  };
  return { factory: () => client, log };
}

test('Gmail: unset user or password is not configured and never connects', async () => {
  let made = 0;
  const r = await fetchGmail('', 'pw', bounds, NOW, () => { made++; });
  assert.deepEqual(r, { name: 'Gmail', configured: false, ok: true, items: [], emails: [], error: null });
  assert.equal(made, 0);
});

test('Gmail: reads the primary inbox read-only and maps emails newest first', async () => {
  const { factory, log } = fakeClient([
    msg(10, { at: '2026-12-05T13:00:00Z', subject: 'Case memo feedback', body: 'Please send the revised memo by 3 PM.' }),
    msg(12, { at: '2026-12-05T14:30:00Z', from: { name: '', address: 'boss@acme.com' }, seen: true, subject: '  Quick call?  ' }),
    msg(11, { at: '2026-12-04T22:00:00Z', subject: 'Last night', category: 'promotions' }),
  ]);
  const r = await fetchGmail('me@gmail.com', 'abcd efgh ijkl mnop', bounds, NOW, factory);
  assert.equal(r.ok, true);
  assert.deepEqual(log.lock, { path: 'INBOX', opts: { readOnly: true } });
  assert.deepEqual(log.search, { query: { gmraw: GMAIL_QUERY }, opts: { uid: true } });
  assert.equal(GMAIL_QUERY, 'in:inbox newer_than:1d'); // every inbox tab, no category filter
  assert.equal(log.released, true);
  assert.equal(log.loggedOut, true);
  assert.deepEqual(r.emails.map((e) => e.subject), ['Quick call?', 'Case memo feedback', 'Last night']);
  assert.deepEqual(r.emails[0], {
    id: '', source: 'Gmail', from: 'boss@acme.com', fromAddress: 'boss@acme.com', account: 'gmail', subject: 'Quick call?', snippet: 'Body 12',
    received: '2026-12-05T14:30:00.000Z', time: '9:30 AM', unread: false, category: 'primary',
  });
  assert.deepEqual(log.tabs, ['updates', 'forums', 'social', 'promotions']);
  assert.equal(r.emails[2].category, 'promotions');
  assert.equal(r.emails[1].from, 'Prof. Lee');
  assert.equal(r.emails[1].snippet, 'Please send the revised memo by 3 PM.');
  assert.equal(r.emails[1].unread, true);
  assert.equal(r.emails[2].time, 'Yesterday 5:00 PM');
});

test('Gmail: drops mail older than 24 hours and keeps only the newest 50', async () => {
  const many = Array.from({ length: 60 }, (_, i) => msg(i + 1, { at: new Date(NOW - (60 - i) * 60000).toISOString() }));
  many.push(msg(99, { at: '2026-12-04T14:00:00Z' })); // 25 hours ago, but the newest UID
  const { factory, log } = fakeClient(many);
  const r = await fetchGmail('u', 'p', bounds, NOW, factory);
  assert.equal(log.fetches[0].range.split(',').length, MAX_EMAILS);
  assert.equal(r.emails.some((e) => e.subject === 'Subject 99'), false);
  assert.equal(r.emails[0].subject, 'Subject 60');
});

test('Gmail: no mail is ok with no emails and no fetches', async () => {
  const { factory, log } = fakeClient([]);
  const r = await fetchGmail('u', 'p', bounds, NOW, factory);
  assert.deepEqual([r.ok, r.emails, log.fetches.length], [true, [], 0]);
});

test('Gmail: a wrong app password reports Login failed without leaking secrets', async () => {
  const err = Object.assign(new Error('Invalid credentials for me@gmail.com pw=secret'), { authenticationFailed: true });
  const { factory, log } = fakeClient([], { failConnect: err });
  const r = await fetchGmail('me@gmail.com', 'secret', bounds, NOW, factory);
  assert.deepEqual(r, { name: 'Gmail', configured: true, ok: false, items: [], emails: [], error: 'Login failed' });
  assert.equal(log.loggedOut, true);
});

test('Gmail: other failures report Network error and still release the lock', async () => {
  const { factory, log } = fakeClient([msg(1)], { failSearch: new Error('socket hang up secret') });
  const r = await fetchGmail('u', 'secret', bounds, NOW, factory);
  assert.equal(r.error, 'Network error');
  assert.equal(log.released, true);
  assert.equal(log.loggedOut, true);
});

test('textPart prefers plain text, falls back to HTML, skips attachments', () => {
  assert.equal(textPart(plain()).part, '1');
  assert.equal(textPart(plain()).html, false);
  const htmlOnly = { type: 'multipart/mixed', childNodes: [
    { part: '1', type: 'text/plain', disposition: 'attachment' },
    { part: '2', type: 'text/html', encoding: 'base64', parameters: { charset: 'utf-8' } },
  ] };
  assert.deepEqual(textPart(htmlOnly), { part: '2', encoding: 'base64', charset: 'utf-8', html: true });
  assert.equal(textPart({ type: 'text/plain' }).part, '1');
  assert.equal(textPart({ type: 'image/png' }), null);
});

test('snippetFrom decodes base64, quoted-printable, charsets and HTML', () => {
  const b64 = Buffer.from(Buffer.from('Héllo — see you at 3').toString('base64'));
  assert.equal(snippetFrom(b64, { encoding: 'base64', charset: 'utf-8' }), 'Héllo — see you at 3');
  const qp = Buffer.from('Caf=C3=A9 at noon, bring the=\r\n deck', 'latin1');
  assert.equal(snippetFrom(qp, { encoding: 'quoted-printable', charset: 'utf-8' }), 'Café at noon, bring the deck');
  const latin = Buffer.from('Caf\xe9', 'latin1');
  assert.equal(snippetFrom(latin, { encoding: '8bit', charset: 'iso-8859-1' }), 'Café');
  const html = Buffer.from('<html><head><style>p{}</style></head><body><p>Hi&nbsp;Ishan &amp; team</p><script>x()</script><p>Due&#160;today</p></body></html>');
  assert.equal(snippetFrom(html, { html: true }), 'Hi Ishan & team Due today');
  assert.equal(snippetFrom(Buffer.from('ok'), { charset: 'not-a-charset' }), 'ok');
});

test('snippetFrom cuts quoted replies and long text', () => {
  const reply = Buffer.from('Sounds good.\r\nOn Fri, Dec 4, 2026 at 9:00 AM Lee <lee@school.edu> wrote:\r\n> old text');
  assert.equal(snippetFrom(reply, {}), 'Sounds good.');
  const long = snippetFrom(Buffer.from('word '.repeat(100)), {});
  assert.ok(long.length <= 200);
  assert.ok(long.endsWith('…'));
});

test('accountOf: mail sent to any school address goes in the School card', () => {
  assert.equal(accountOf({ to: [{ address: 'STUDENT1@state.edu' }] }), 'outlook');
  assert.equal(accountOf({ to: [{ address: 'me@gmail.com' }], cc: [{ address: 'x@mail.college.edu' }] }), 'outlook');
  assert.equal(accountOf({ to: [{ address: 'me@uni.ac.uk' }] }), 'outlook');
  assert.equal(accountOf({ to: [{ address: 'me@uni.edu.au' }] }), 'outlook');
  assert.equal(accountOf({ to: [{ address: 'me@gmail.com' }] }), 'gmail');
  assert.equal(accountOf({ to: [{ address: 'me@education.com' }] }), 'gmail');
  assert.equal(accountOf({ to: [{ address: 'me@edu.example.com' }] }), 'gmail');
  assert.equal(accountOf(undefined), 'gmail');
});
