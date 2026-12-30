import assert from 'node:assert/strict';
import test from 'node:test';
import { reengagementCsvQuery, reengagementQuery, yearBefore } from './client-reengagement-report';

test('Client Re-Engagement Report: twelve months back and filters', () => {
  assert.deepEqual(
    [yearBefore('2026-10-17'), yearBefore('2028-02-29'), yearBefore('2027-01-01'), yearBefore('2026-12-31')],
    ['2025-10-17', '2027-02-28', '2026-01-01', '2025-12-31'],
  );
  assert.deepEqual(reengagementQuery.parse({}), {});
  assert.equal(reengagementQuery.safeParse({ from: '2026-01-01' }).success, false, 'the report has no filters');
  assert.equal(reengagementCsvQuery.safeParse({ columns: 'phone,email' }).success, true);
});
