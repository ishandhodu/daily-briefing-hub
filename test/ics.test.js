import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { todayBounds } from '../lib/today.js';
import { parseIcsForToday, fetchIcsSource } from '../lib/sources/ics.js';

const bounds = todayBounds(new Date('2026-12-05T15:00:00Z'));
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}.ics`, import.meta.url), 'utf8');
const parse = (name, kind = 'event') => parseIcsForToday(fixture(name), bounds, { source: 'Test', kind });

test('timed event today is included with group and time', () => {
  const items = parse('timed', 'assignment');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'MCFE client meeting');
  assert.equal(items[0].group, 'afternoon');
  assert.equal(items[0].time, '2:00 PM – 3:00 PM');
  assert.equal(items[0].allDay, false);
  assert.equal(items[0].kind, 'assignment');
  assert.equal(items[0].source, 'Test');
  assert.equal(items[0].id, '');
  assert.equal(items[0].overdue, false);
});

test('UTC event converts to Eastern', () => {
  assert.deepEqual(parse('utc-previous-night'), []);
});

test("all-day event on today's date is included; tomorrow's is not", () => {
  const items = parse('all-day');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Today all day');
  assert.equal(items[0].allDay, true);
  assert.equal(items[0].group, 'anytime');
  assert.equal(items[0].time, null);
});

test('23:59 Eastern due time counts as today', () => {
  const items = parse('canvas-due', 'assignment');
  assert.equal(items.length, 1);
  assert.equal(items[0].group, 'evening');
  assert.equal(items[0].time, '11:59 PM');
});

test('weekly event expands to today', () => {
  const items = parse('weekly');
  assert.equal(items.length, 1);
  assert.equal(items[0].time, '9:00 AM – 10:00 AM');
});

test("EXDATE removes today's occurrence", () => {
  assert.deepEqual(parse('weekly-exdate'), []);
});

test('moved occurrence uses its new time', () => {
  const items = parse('weekly-moved');
  assert.equal(items.length, 1);
  assert.equal(items[0].time, '1:00 PM – 2:00 PM');
});

test('fetchIcsSource with no url is not configured', async () => {
  const r = await fetchIcsSource({ name: 'Canvas', url: '', kind: 'assignment' }, bounds);
  assert.deepEqual(r, { name: 'Canvas', configured: false, ok: true, items: [], error: null });
});

test('fetchIcsSource on HTTP 500 reports error', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500 });
  const r = await fetchIcsSource({ name: 'Canvas', url: 'https://x.example/y.ics', kind: 'event' }, bounds, fetchImpl);
  assert.equal(r.configured, true);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'HTTP 500');
  assert.deepEqual(r.items, []);
});

test('fetchIcsSource returns parsed items on success', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => fixture('timed') });
  const r = await fetchIcsSource({ name: 'Google', url: 'https://x.example/y.ics', kind: 'event' }, bounds, fetchImpl);
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].source, 'Google');
});

const wrap = (...events) => `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\n${events.join('\n')}\nEND:VCALENDAR`;
const vevent = (lines) => `BEGIN:VEVENT\n${lines.join('\n')}\nEND:VEVENT`;
const NY = 'TZID=America/New_York';
const parseText = (text) => parseIcsForToday(text, bounds, { source: 'Test', kind: 'event' });

test('cancelled single event is excluded', () => {
  const text = wrap(
    vevent(['UID:c1', `DTSTART;${NY}:20261205T140000`, `DTEND;${NY}:20261205T150000`, 'STATUS:cancelled', 'SUMMARY:Gone']),
    vevent(['UID:c2', `DTSTART;${NY}:20261205T160000`, `DTEND;${NY}:20261205T170000`, 'STATUS:CONFIRMED', 'SUMMARY:Stays']),
  );
  assert.deepEqual(parseText(text).map((i) => i.title), ['Stays']);
});

test('weekly series with a cancelled override for today shows nothing today', () => {
  const text = wrap(
    vevent(['UID:w1', `DTSTART;${NY}:20261121T090000`, `DTEND;${NY}:20261121T100000`, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Standup']),
    vevent(['UID:w1', `RECURRENCE-ID;${NY}:20261205T090000`, `DTSTART;${NY}:20261205T090000`, `DTEND;${NY}:20261205T100000`, 'STATUS:CANCELLED', 'SUMMARY:Standup']),
  );
  assert.deepEqual(parseText(text), []);
});

test('occurrence moved into today from another day shows at its new time', () => {
  const text = wrap(
    vevent(['UID:w2', `DTSTART;${NY}:20261121T090000`, `DTEND;${NY}:20261121T100000`, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Standup']),
    vevent(['UID:w2', `RECURRENCE-ID;${NY}:20261128T090000`, `DTSTART;${NY}:20261205T150000`, `DTEND;${NY}:20261205T160000`, 'SUMMARY:Standup moved']),
  );
  const items = parseText(text);
  assert.deepEqual(items.map((i) => [i.title, i.time]), [['Standup', '9:00 AM – 10:00 AM'], ['Standup moved', '3:00 PM – 4:00 PM']]);
});

test('fetchIcsSource rewrites webcal:// to https://', async () => {
  let seen;
  const f = async (u) => { seen = u; return { ok: true, status: 200, text: async () => fixture('timed') }; };
  await fetchIcsSource({ name: 'G', url: 'webcal://x.example/y.ics', kind: 'event' }, bounds, f);
  assert.equal(seen, 'https://x.example/y.ics');
});

test('fetchIcsSource: thrown error becomes Network error without leaking the url', async () => {
  const f = async (u) => { throw new Error(`failed ${u}`); };
  const r = await fetchIcsSource({ name: 'G', url: 'https://secret.example/key.ics', kind: 'event' }, bounds, f);
  assert.deepEqual([r.ok, r.error], [false, 'Network error']);
});

test("fetchIcsSource: unparseable calendar -> Couldn't read the calendar file", async () => {
  const f = async () => ({ ok: true, status: 200, text: async () => 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:zzz\nRRULE:FREQ=BOGUS\nEND:VEVENT\nEND:VCALENDAR' });
  const r = await fetchIcsSource({ name: 'G', url: 'https://x.example/y.ics', kind: 'event' }, bounds, f);
  assert.deepEqual([r.ok, r.error], [false, "Couldn't read the calendar file"]);
});

test('multi-day timed event overlapping today shows as anytime (Fri-Sun on Saturday)', () => {
  const text = wrap(vevent(['UID:m1', `DTSTART;${NY}:20261204T090000`, `DTEND;${NY}:20261206T170000`, 'SUMMARY:Conference']));
  const [it] = parseText(text);
  assert.equal(it.title, 'Conference');
  assert.equal(it.group, 'anytime');
  assert.equal(it.time, null);
  assert.equal(it.allDay, false);
});

test('timed event that started yesterday and ends today shows Until time', () => {
  const text = wrap(vevent(['UID:m2', `DTSTART;${NY}:20261204T220000`, `DTEND;${NY}:20261205T170000`, 'SUMMARY:Hackathon']));
  const [it] = parseText(text);
  assert.equal(it.time, 'Until 5:00 PM');
  assert.equal(it.group, 'anytime');
});

test('timed event that ended exactly at midnight is not today', () => {
  const text = wrap(vevent(['UID:m3', `DTSTART;${NY}:20261204T220000`, `DTEND;${NY}:20261205T000000`, 'SUMMARY:Late']));
  assert.deepEqual(parseText(text), []);
});
