import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprintOf, offlineAudit, writtenAt } from './offline';

test('a note written offline keeps a plausible device time and is never refused for its clock', () => {
  const now = new Date('2026-10-17T10:00:00Z');
  assert.equal(writtenAt(undefined, now), now, 'online notes use the server time');
  assert.equal(
    writtenAt('2026-10-17T08:30:00+05:30', now).toISOString(),
    '2026-10-17T03:00:00.000Z',
    'offsets are honoured',
  );
  assert.equal(
    writtenAt('2026-10-17T10:01:30Z', now).toISOString(),
    '2026-10-17T10:00:00.000Z',
    'a clock slightly ahead is clamped to now',
  );
  assert.equal(writtenAt('2026-10-17T10:03:00Z', now), now, 'a clock far ahead falls back to the server time');
  assert.equal(
    writtenAt('2026-10-10T10:00:00Z', now).toISOString(),
    '2026-10-10T10:00:00.000Z',
    'exactly seven days is kept',
  );
  assert.equal(writtenAt('2026-10-10T09:59:59Z', now), now, 'older notes show when they reached the server');
  assert.deepEqual(offlineAudit(undefined), {});
  assert.deepEqual(offlineAudit('2026-10-17T08:30:00Z'), { recordedOffline: true, clientAt: '2026-10-17T08:30:00Z' });
  assert.equal(fingerprintOf({ a: 1 }), fingerprintOf({ a: 1 }));
  assert.notEqual(fingerprintOf({ a: 1 }), fingerprintOf({ a: 2 }));
});
