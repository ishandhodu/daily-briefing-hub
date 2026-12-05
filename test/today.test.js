import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayBounds, groupFor, formatTime, TZ } from '../lib/today.js';

test('todayBounds at 2026-12-05T03:30:00Z is Dec 4 in Eastern', () => {
  const { start, end, dateKey } = todayBounds(new Date('2026-12-05T03:30:00Z'));
  assert.equal(dateKey, '2026-12-04');
  assert.equal(start.toISOString(), '2026-12-04T05:00:00.000Z');
  assert.equal(end.toISOString(), '2026-12-05T05:00:00.000Z');
});

test('todayBounds on DST start day is 23 hours', () => {
  const { start, end } = todayBounds(new Date('2026-03-08T15:00:00Z'));
  assert.equal(end - start, 23 * 3600e3);
});

test('todayBounds on DST end day is 25 hours', () => {
  const { start, end } = todayBounds(new Date('2026-11-01T15:00:00Z'));
  assert.equal(end - start, 25 * 3600e3);
});

test('groupFor splits the day at 12:00 and 17:00 Eastern', () => {
  assert.equal(groupFor(new Date('2026-12-05T16:59:00Z'), false), 'morning');
  assert.equal(groupFor(new Date('2026-12-05T17:00:00Z'), false), 'afternoon');
  assert.equal(groupFor(new Date('2026-12-05T21:59:00Z'), false), 'afternoon');
  assert.equal(groupFor(new Date('2026-12-05T22:00:00Z'), false), 'evening');
});

test('groupFor returns anytime for no time or all-day', () => {
  assert.equal(groupFor(null, false), 'anytime');
  assert.equal(groupFor(new Date('2026-12-05T22:00:00Z'), true), 'anytime');
});

test('formatTime renders Eastern 12-hour time', () => {
  assert.equal(formatTime(new Date('2026-12-05T14:05:00Z')), '9:05 AM');
  assert.equal(TZ, 'America/New_York');
});
