import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDays,
  clippedSeconds,
  localMidnight,
  offlineInstant,
  periodDays,
  seconds,
  validLocalDate,
  validateInterval,
} from './time-policy';
test('company calendar boundaries retain spring and autumn DST day lengths', () => {
  const zone = 'America/New_York';
  assert.equal((+localMidnight('2026-03-09', zone) - +localMidnight('2026-03-08', zone)) / 1000, 82800);
  assert.equal((+localMidnight('2026-11-02', zone) - +localMidnight('2026-11-01', zone)) / 1000, 90000);
  assert.equal(localMidnight('2026-03-09', zone).toISOString(), '2026-03-09T04:00:00.000Z');
});
test('midnight clipping conserves seconds with fractional endpoints', () => {
  const start = new Date('2026-10-14T18:29:59.400Z'),
    end = new Date('2026-10-14T18:30:00.600Z');
  const midnight = localMidnight('2026-10-15', 'Asia/Kolkata');
  const before = clippedSeconds(start, end, localMidnight('2026-10-14', 'Asia/Kolkata'), midnight);
  const after = clippedSeconds(start, end, midnight, localMidnight('2026-10-16', 'Asia/Kolkata'));
  assert.equal(before + after, seconds(start, end));
  assert.equal(before + after, 1);
  assert.equal(
    clippedSeconds(
      new Date('2026-10-14T18:00Z'),
      new Date('2026-10-14T19:00Z'),
      midnight,
      localMidnight('2026-10-16', 'Asia/Kolkata'),
    ),
    1800,
  );
});
test('week grouping follows company weekday across year boundary', () => {
  assert.deepEqual(periodDays('2027-01-01', 'week', 0), [
    '2026-12-27',
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
  ]);
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(validLocalDate('2026-02-29'), false);
});
test('manual duration constraints never impose a running-timer stop cap', () => {
  const end = new Date('2026-10-15T12:00Z'),
    start = new Date('1920-01-01T00:00Z');
  assert.ok(seconds(start, end) > 2147483647);
  assert.doesNotThrow(() => validateInterval(start, end, false, end));
  assert.doesNotThrow(() => validateInterval(end, end, false, end));
  assert.equal(seconds(end, end), 0);
  assert.throws(() => validateInterval(end, end, true, end));
  assert.throws(() => validateInterval(start, end, true, end));
});

// Timer changes made offline keep the time they were tapped, within limits.
test('an offline timer change keeps its tap time: up to two minutes of clock skew, at most seven days old', () => {
  const now = new Date('2026-10-17T10:00:00Z');
  assert.equal(offlineInstant(undefined, now), null, 'online changes use the server time');
  assert.equal(offlineInstant('2026-10-17T08:30:00Z', now)?.toISOString(), '2026-10-17T08:30:00.000Z');
  assert.equal(
    offlineInstant('2026-10-17T10:01:30Z', now)?.toISOString(),
    '2026-10-17T10:00:00.000Z',
    'a clock slightly ahead is clamped to now',
  );
  assert.throws(() => offlineInstant('2026-10-17T10:03:00Z', now), /device clock is ahead/);
  assert.equal(
    offlineInstant('2026-10-10T10:00:00Z', now)?.toISOString(),
    '2026-10-10T10:00:00.000Z',
    'exactly seven days is kept',
  );
  assert.throws(() => offlineInstant('2026-10-10T09:59:59Z', now), /more than seven days old/);
});
