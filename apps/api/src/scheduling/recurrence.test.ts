import assert from 'node:assert/strict';
import test from 'node:test';
import { generateOccurrences } from './recurrence';
test('weekly visits retain company local clock across DST with fixed elapsed duration', () => {
  const visits = generateOccurrences(
    new Date('2026-03-01T14:00:00Z'),
    new Date('2026-03-01T15:00:00Z'),
    'WEEKLY',
    3,
    'America/New_York',
  );
  assert.equal(visits[1].startAt.toISOString(), '2026-03-08T13:00:00.000Z');
  assert.equal(visits[2].startAt.toISOString(), '2026-03-15T13:00:00.000Z');
  assert.equal(visits[1].endAt.getTime() - visits[1].startAt.getTime(), 3600000);
});
test('monthly recurrence clamps short months and returns to original anchor day', () => {
  const visits = generateOccurrences(
    new Date('2026-01-31T03:30:00Z'),
    new Date('2026-01-31T04:30:00Z'),
    'MONTHLY',
    3,
    'Asia/Kolkata',
  );
  assert.equal(visits[1].startAt.toISOString(), '2026-02-28T03:30:00.000Z');
  assert.equal(visits[2].startAt.toISOString(), '2026-03-31T03:30:00.000Z');
});
test('biweekly recurrence and bounds are explicit', () => {
  const visits = generateOccurrences(
    new Date('2026-10-15T04:00:00Z'),
    new Date('2026-10-15T05:00:00Z'),
    'BIWEEKLY',
    2,
    'Asia/Kolkata',
  );
  assert.equal(visits[1].startAt.toISOString(), '2026-10-29T04:00:00.000Z');
  assert.throws(() => generateOccurrences(new Date(), new Date(), 'WEEKLY', 1, 'Asia/Kolkata'));
  assert.throws(() => generateOccurrences(new Date(), new Date(), 'WEEKLY', 53, 'Asia/Kolkata'));
});
test('nonexistent and ambiguous local occurrences fail instead of silently moving', () => {
  assert.throws(
    () =>
      generateOccurrences(
        new Date('2026-03-01T07:30:00Z'),
        new Date('2026-03-01T08:30:00Z'),
        'WEEKLY',
        2,
        'America/New_York',
      ),
    /nonexistent/,
  );
  assert.throws(
    () =>
      generateOccurrences(
        new Date('2026-10-25T05:30:00Z'),
        new Date('2026-10-25T06:30:00Z'),
        'WEEKLY',
        2,
        'America/New_York',
      ),
    /ambiguous/,
  );
});
