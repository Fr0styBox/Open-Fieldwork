import assert from 'node:assert/strict';
import test from 'node:test';
import { setBounded } from './bounded-map';

test('a full limiter map drops expired entries first and keeps limits that are still running', () => {
  const map = new Map<string, { until: number }>();
  const now = 1_000;
  const expired = (value: { until: number }) => value.until <= now;
  setBounded(map, 'victim', { until: now + 900 }, expired, 3);
  setBounded(map, 'old-1', { until: now - 1 }, expired, 3);
  setBounded(map, 'old-2', { until: now - 1 }, expired, 3);
  setBounded(map, 'new', { until: now + 900 }, expired, 3);
  assert.deepEqual([...map.keys()], ['victim', 'new'], 'only expired entries were removed');
});

test('when every entry is active, only the least recently updated ones are dropped', () => {
  const map = new Map<string, number>();
  const never = () => false;
  for (const key of ['a', 'b', 'c']) setBounded(map, key, 1, never, 3);
  setBounded(map, 'a', 2, never, 3);
  setBounded(map, 'd', 1, never, 3);
  assert.deepEqual(
    [...map.keys()],
    ['c', 'a', 'd'],
    'b was the least recently updated; a moved to the end when it changed',
  );
  assert.equal(map.get('a'), 2);
});
