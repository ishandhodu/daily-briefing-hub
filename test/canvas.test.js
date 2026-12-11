import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCourse, parseUpcoming, fetchCanvas } from '../lib/sources/canvas.js';
import { todayBounds } from '../lib/today.js';

// Saturday Dec 5, 2026, 10:00 AM in New York.
const NOW = new Date('2026-12-05T15:00:00Z');
const bounds = todayBounds(NOW);

const ev = (uid, start, summary, extra = '') => `BEGIN:VEVENT
UID:${uid}
DTSTAMP:20261201T000000Z
${start}
SUMMARY:${summary}
${extra}END:VEVENT`;
const cal = (...events) => `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//t//EN\n${events.join('\n')}\nEND:VCALENDAR`;

const FEED = cal(
  ev('late', 'DTSTART:20261220T045900Z', 'Final paper [OIM3690-01]'),
  ev('today', 'DTSTART:20261206T045900Z', 'Case memo [OIM3690-01]'),
  ev('tomorrow', 'DTSTART:20261206T170000Z', 'Quiz 4 [FIN2000]'),
  ev('allday', 'DTSTART;VALUE=DATE:20261209', 'Reading response'),
  ev('past', 'DTSTART:20261204T170000Z', 'Old homework [FIN2000]'),
  ev('cancelled', 'DTSTART:20261207T170000Z', 'Dropped [FIN2000]', 'STATUS:CANCELLED\n'),
);

test('splitCourse takes the course code off the end of a Canvas title', () => {
  assert.deepEqual(splitCourse('Case memo [OIM3690-01]'), { title: 'Case memo', course: 'OIM3690-01' });
  assert.deepEqual(splitCourse('Reading response'), { title: 'Reading response', course: null });
  assert.deepEqual(splitCourse('[OIM3690]'), { title: '[OIM3690]', course: null });
  assert.deepEqual(splitCourse(''), { title: '(untitled)', course: null });
});

test('parseUpcoming lists the next two weeks soonest first, skipping past and cancelled', () => {
  const r = parseUpcoming(FEED, bounds);
  assert.deepEqual(r.map((a) => [a.title, a.course, a.dueLabel]), [
    ['Case memo', 'OIM3690-01', 'Today, 11:59 PM'],
    ['Quiz 4', 'FIN2000', 'Tomorrow, 12:00 PM'],
    ['Reading response', null, 'Wed, Dec 9'],
  ]);
  assert.equal(r[2].allDay, true);
  // Due Dec 19 at 11:59 PM, 14 days out: past the window. A 15-day window takes it in.
  assert.equal(parseUpcoming(FEED, bounds, 15).at(-1).title, 'Final paper');
});

test('fetchCanvas reads the feed once for today and for the School list', async () => {
  let calls = 0;
  const f = async () => { calls++; return { ok: true, status: 200, text: async () => FEED }; };
  const r = await fetchCanvas('webcal://canvas.example/feeds/calendars/user_k.ics', bounds, f);
  assert.equal(calls, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.title), ['Case memo [OIM3690-01]']);
  assert.equal(r.upcoming.length, 3);
  assert.deepEqual(await fetchCanvas('', bounds, f), { name: 'Canvas', configured: false, ok: true, items: [], upcoming: [], error: null });
  const down = await fetchCanvas('https://c.example/feeds/calendars/user_k.ics', bounds, async () => ({ ok: false, status: 404 }));
  assert.equal(down.error, 'Feed link not found. It may have been reset; copy a fresh one');
});

test('fetchCanvas explains a wrong or broken link in plain words, without fetching bad links', async () => {
  let calls = 0;
  const page = async () => { calls++; return { ok: true, status: 200, text: async () => '<!doctype html><title>Log in to Canvas</title>' }; };
  const wrong = await fetchCanvas('https://school.instructure.com/calendar', bounds, page);
  assert.match(wrong.error, /isn't the Canvas calendar feed link/);
  assert.equal((await fetchCanvas('school calendar', bounds, page)).error, 'That is not a link. Paste the full feed address');
  assert.equal(calls, 0);
  const html = await fetchCanvas('https://school.instructure.com/feeds/calendars/user_k.ics', bounds, page);
  assert.match(html.error, /opened a web page, not a calendar feed/);
  const expired = await fetchCanvas(' https://school.instructure.com/feeds/calendars/user_k.ics ', bounds, async () => ({ ok: false, status: 401 }));
  assert.equal(expired.error, 'Feed link is private or expired. Copy a fresh one');
});
