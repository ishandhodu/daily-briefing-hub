import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCourse, parseUpcoming, fetchCanvas, fetchCanvasAnnouncements, feedUrls, courseFromFeedTitle } from '../lib/sources/canvas.js';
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

const FEED_A = 'https://babson.instructure.com/feeds/announcements/enrollment_abc.atom';
const FEED_B = 'https://babson.instructure.com/feeds/announcements/enrollment_def.atom';
const atom = (title, entries) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${title}</title>
  <link href="https://babson.instructure.com/courses/1/announcements"/>
  ${entries.map((e) => `<entry>
    <title>${e.title}</title>
    <published>${e.at}</published>
    <updated>${e.at}</updated>
    <link rel="alternate" href="${e.href}"/>
    <content type="html">${e.content}</content>
  </entry>`).join('\n')}
</feed>`;

const FEEDS = {
  [FEED_A]: atom('OIM3690-01: Announcements Feed', [
    { title: 'Room change', at: '2026-12-03T14:00:00Z', href: 'https://babson.instructure.com/courses/1/discussion_topics/9', content: '&lt;p&gt;We meet in &lt;b&gt;Olin 120&lt;/b&gt;&amp;nbsp;today.&lt;/p&gt;' },
    { title: 'Way back', at: '2026-11-20T14:00:00Z', href: 'https://babson.instructure.com/x', content: 'old' },
  ]),
  [FEED_B]: atom('Corporate Finance Announcements Feed', [
    { title: 'Grades &amp; feedback posted', at: '2026-12-05T13:30:00Z', href: 'javascript:alert(1)', content: 'x'.repeat(300) },
  ]),
};
const feedFetch = (overrides = {}) => {
  const calls = [];
  const f = async (url) => {
    calls.push(String(url));
    if (overrides[url]) return overrides[url]();
    return { ok: true, status: 200, text: async () => FEEDS[url] };
  };
  f.calls = calls;
  return f;
};

test('feedUrls splits on commas, spaces and new lines and keeps only https links', () => {
  assert.deepEqual(feedUrls(` ${FEED_A},\n${FEED_B}  http://bad.example/x not-a-url `), [FEED_A, FEED_B]);
  assert.deepEqual(feedUrls(undefined), []);
});

test('courseFromFeedTitle drops the "Announcements Feed" ending', () => {
  assert.equal(courseFromFeedTitle('OIM3690-01: Announcements Feed'), 'OIM3690-01');
  assert.equal(courseFromFeedTitle('Corporate Finance Announcements Feed'), 'Corporate Finance');
  assert.equal(courseFromFeedTitle('Announcements Feed'), null);
});

test('announcements merge every course feed, last 7 days only, newest first, as plain text', async () => {
  const f = feedFetch();
  const r = await fetchCanvasAnnouncements(`${FEED_A},${FEED_B}`, NOW, f);
  assert.equal(r.ok, true);
  assert.deepEqual(r.announcements.map((a) => [a.title, a.course, a.postedLabel]), [
    ['Grades & feedback posted', 'Corporate Finance', 'Today, 8:30 AM'],
    ['Room change', 'OIM3690-01', 'Thu, Dec 3, 9:00 AM'],
  ]);
  assert.equal(r.announcements[1].excerpt, 'We meet in Olin 120 today.');
  assert.equal(r.announcements[0].excerpt.length, 160);
  assert.equal(r.announcements[0].url, null, 'links must stay on the Canvas site');
  assert.equal(r.announcements[1].url, 'https://babson.instructure.com/courses/1/discussion_topics/9');
  assert.deepEqual(f.calls, [FEED_A, FEED_B]);
});

test('no feed links means announcements are not set up and nothing is fetched', async () => {
  const f = feedFetch();
  assert.equal((await fetchCanvasAnnouncements('', NOW, f)).configured, false);
  assert.equal(f.calls.length, 0);
});

test('one broken feed keeps the others and reports the failure without leaking the link', async () => {
  const r = await fetchCanvasAnnouncements(`${FEED_A} ${FEED_B}`, NOW, feedFetch({ [FEED_B]: async () => { throw new Error(`ECONNRESET ${FEED_B}`); } }));
  assert.equal(r.ok, false);
  assert.equal(r.error, '1 of 2 course feeds could not be read');
  assert.deepEqual(r.announcements.map((a) => a.title), ['Room change']);
  const gone = await fetchCanvasAnnouncements(FEED_A, NOW, feedFetch({ [FEED_A]: async () => ({ ok: false, status: 404 }) }));
  assert.deepEqual([gone.ok, gone.announcements.length], [false, 0]);
});

test('fetchCanvas explains a wrong or broken link in plain words, without fetching bad links', async () => {
  let calls = 0;
  const page = async () => { calls++; return { ok: true, status: 200, text: async () => '<!doctype html><title>Log in to Canvas</title>' }; };
  const wrong = await fetchCanvas('https://babson.instructure.com/calendar', bounds, page);
  assert.match(wrong.error, /isn't the Canvas calendar feed link/);
  assert.equal((await fetchCanvas('babson calendar', bounds, page)).error, 'That is not a link. Paste the full feed address');
  assert.equal(calls, 0);
  const html = await fetchCanvas('https://babson.instructure.com/feeds/calendars/user_k.ics', bounds, page);
  assert.match(html.error, /opened a web page, not a calendar feed/);
  const expired = await fetchCanvas(' https://babson.instructure.com/feeds/calendars/user_k.ics ', bounds, async () => ({ ok: false, status: 401 }));
  assert.equal(expired.error, 'Feed link is private or expired. Copy a fresh one');
});
