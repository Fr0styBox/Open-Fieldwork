import assert from 'node:assert/strict';
import test from 'node:test';
import { contactInfoCsvQuery, contactInfoQuery, percentText } from './contact-info-report';

test('Client contact info and Property list: tax percentages and filters', () => {
  assert.deepEqual(
    [percentText(825), percentText(1800), percentText(1250), percentText(5), percentText(0)],
    ['8.25', '18', '12.5', '0.05', '0'],
  );
  assert.deepEqual(contactInfoQuery.parse({}), {});
  assert.equal(contactInfoQuery.safeParse({ status: 'LEAD' }).success, false, 'the report has no filters');
  assert.equal(contactInfoCsvQuery.safeParse({ columns: 'phone,email' }).success, true);
});
