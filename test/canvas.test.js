import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCourse, parseUpcoming, fetchCanvas, fetchCanvasAnnouncements, canvasBase } from '../lib/sources/canvas.js';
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
  const r = await fetchCanvas('webcal://canvas.example/feed.ics', bounds, f);
  assert.equal(calls, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.title), ['Case memo [OIM3690-01]']);
  assert.equal(r.upcoming.length, 3);
  assert.deepEqual(await fetchCanvas('', bounds, f), { name: 'Canvas', configured: false, ok: true, items: [], upcoming: [], error: null });
  const down = await fetchCanvas('https://c.example/f.ics', bounds, async () => ({ ok: false, status: 404 }));
  assert.equal(down.error, 'HTTP 404');
});

test('canvasBase only accepts an https host', () => {
  assert.equal(canvasBase('webcal://babson.instructure.com/feeds/calendars/user_1.ics'), 'https://babson.instructure.com');
  assert.equal(canvasBase('http://babson.instructure.com/x.ics'), null);
  assert.equal(canvasBase('not a url'), null);
});

function canvasApi({ courses = [{ id: 1, course_code: 'OIM3690' }, { id: 2, name: 'Finance', access_restricted_by_date: true }], list, status = 200 } = {}) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url: String(url), auth: opts?.headers?.Authorization });
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    const body = String(url).includes('/courses') ? courses : list;
    return { ok: true, status: 200, json: async () => body };
  };
  f.calls = calls;
  return f;
}

const ICS = 'https://babson.instructure.com/feeds/calendars/user_1.ics';

test('announcements come from active courses, newest first, with plain-text excerpts', async () => {
  const f = canvasApi({ list: [
    { title: 'Room change', posted_at: '2026-12-03T14:00:00Z', context_code: 'course_1', message: '<p>We meet in <b>Olin 120</b>&nbsp;today.</p>', html_url: 'https://babson.instructure.com/courses/1/discussion_topics/9' },
    { title: 'Grades posted', posted_at: '2026-12-05T13:30:00Z', context_code: 'course_1', message: 'x'.repeat(300), html_url: 'javascript:alert(1)' },
  ] });
  const r = await fetchCanvasAnnouncements('tok', ICS, NOW, f);
  assert.equal(r.ok, true);
  assert.deepEqual(r.announcements.map((a) => [a.title, a.course, a.postedLabel]), [
    ['Grades posted', 'OIM3690', 'Today, 8:30 AM'],
    ['Room change', 'OIM3690', 'Thu, Dec 3, 9:00 AM'],
  ]);
  assert.equal(r.announcements[1].excerpt, 'We meet in Olin 120 today.');
  assert.equal(r.announcements[0].excerpt.length, 160);
  assert.equal(r.announcements[0].url, null, 'links must stay on the Canvas host');
  assert.equal(r.announcements[1].url, 'https://babson.instructure.com/courses/1/discussion_topics/9');
  assert.equal(f.calls[0].auth, 'Bearer tok');
  assert.match(f.calls[1].url, /context_codes\[\]=course_1&start_date=2026-11-28&end_date=2026-12-06/);
  assert.doesNotMatch(f.calls[1].url, /course_2/);
});

test('announcements need both a token and the Canvas feed URL', async () => {
  const f = canvasApi();
  assert.equal((await fetchCanvasAnnouncements('', ICS, NOW, f)).configured, false);
  assert.equal((await fetchCanvasAnnouncements('tok', '', NOW, f)).configured, false);
  assert.equal(f.calls.length, 0);
});

test('a rejected token or network failure is reported, never thrown', async () => {
  assert.equal((await fetchCanvasAnnouncements('bad', ICS, NOW, canvasApi({ status: 401 }))).error, 'Token rejected');
  assert.equal((await fetchCanvasAnnouncements('tok', ICS, NOW, canvasApi({ status: 503 }))).error, 'HTTP 503');
  const r = await fetchCanvasAnnouncements('tok', ICS, NOW, async () => { throw new Error('ECONNRESET tok'); });
  assert.deepEqual(r, { name: 'Canvas announcements', configured: true, ok: false, items: [], announcements: [], error: 'Network error' });
});

test('no active courses means no announcements call', async () => {
  const f = canvasApi({ courses: [] });
  const r = await fetchCanvasAnnouncements('tok', ICS, NOW, f);
  assert.deepEqual(r.announcements, []);
  assert.equal(f.calls.length, 1);
});
