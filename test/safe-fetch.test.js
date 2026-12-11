import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchFeed, isPrivateAddress, isPrivateHost } from '../lib/safe-fetch.js';
import { canvas } from '../lib/connect.js';
import { parseIcsForToday } from '../lib/sources/ics.js';
import { todayBounds } from '../lib/today.js';

const CAL = 'BEGIN:VCALENDAR\nEND:VCALENDAR';
const publicDns = async () => [{ address: '93.184.216.34' }];

test('private addresses and hosts are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
  for (const h of ['localhost', 'db.internal', 'printer.local', 'intranet', '[::1]', '10.0.0.1']) assert.equal(isPrivateHost(h), true, h);
  assert.equal(isPrivateHost('school.instructure.com'), false);
});

test('fetchFeed: a redirect to a private address is refused', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/admin' } });
  };
  const r = await fetchFeed('https://evil.example/feeds/calendars/x.ics', fetchImpl, { resolve: publicDns });
  assert.deepEqual(r, { ok: false, problem: 'blocked' });
  assert.deepEqual(seen, ['https://evil.example/feeds/calendars/x.ics']);
});

test('fetchFeed: a public name that points at a private address is refused before any request', async () => {
  let called = false;
  const r = await fetchFeed('https://127.0.0.1.nip.example/x.ics', async () => { called = true; return new Response(CAL); },
    { resolve: async () => [{ address: '127.0.0.1' }] });
  assert.deepEqual(r, { ok: false, problem: 'blocked' });
  assert.equal(called, false);
});

test('fetchFeed: follows a few public redirects, then stops; refuses http and huge feeds', async () => {
  let hops = 0;
  const redirecting = async () => { hops += 1; return new Response(null, { status: 301, headers: { location: `/next${hops}.ics` } }); };
  assert.equal((await fetchFeed('https://a.example/x.ics', redirecting, { resolve: publicDns })).problem, 'blocked');
  assert.equal(hops, 4);
  const once = async (url) => (url.endsWith('/x.ics') ? new Response(null, { status: 302, headers: { location: 'https://b.example/y.ics' } }) : new Response(CAL));
  assert.deepEqual(await fetchFeed('webcal://a.example/x.ics', once, { resolve: publicDns }), { ok: true, status: 200, text: CAL });
  assert.equal((await fetchFeed('http://a.example/x.ics', once, { resolve: publicDns })).problem, 'blocked');
  const huge = async () => new Response('x'.repeat(5000));
  assert.deepEqual(await fetchFeed('https://a.example/x.ics', huge, { resolve: publicDns, maxBytes: 1000 }), { ok: false, problem: 'too large' });
});

test('canvas.check: a link that redirects inside a private network is refused', async () => {
  const fetchImpl = async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } });
  const r = await canvas.check('https://school.example/feeds/calendars/user_a.ics', fetchImpl);
  assert.match(r.error, /can't be used/);
});

test('events repeating every second or hour are skipped instead of expanded', () => {
  const ics = `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN
BEGIN:VEVENT\nUID:a\nDTSTAMP:20261201T000000Z\nDTSTART:20261201T000000Z\nDTEND:20261201T000001Z\nRRULE:FREQ=SECONDLY\nSUMMARY:Flood\nEND:VEVENT
BEGIN:VEVENT\nUID:b\nDTSTAMP:20261201T000000Z\nDTSTART:20261205T150000Z\nDTEND:20261205T160000Z\nSUMMARY:Real\nEND:VEVENT
END:VCALENDAR`;
  const started = Date.now();
  const items = parseIcsForToday(ics, todayBounds(new Date('2026-12-05T15:00:00Z')), { source: 'X', kind: 'event' });
  assert.deepEqual(items.map((i) => i.title), ['Real']);
  assert.ok(Date.now() - started < 1000);
});
