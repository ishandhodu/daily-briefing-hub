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
  const r = await fetchIcsSource({ name: 'Canvas', url: 'https://x/y.ics', kind: 'event' }, bounds, fetchImpl);
  assert.equal(r.configured, true);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'HTTP 500');
  assert.deepEqual(r.items, []);
});

test('fetchIcsSource returns parsed items on success', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => fixture('timed') });
  const r = await fetchIcsSource({ name: 'Google', url: 'https://x/y.ics', kind: 'event' }, bounds, fetchImpl);
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].source, 'Google');
});
