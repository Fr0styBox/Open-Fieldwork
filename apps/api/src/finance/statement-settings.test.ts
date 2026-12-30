import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { orderedLines, statementSettingsInput } from './statement-settings';

test('Work Settings: statements list newest first or oldest first; a blank disclaimer is none', () => {
  const lines = [{ balance: 10000 }, { balance: 15000 }, { balance: 11000 }];
  assert.deepEqual(
    orderedLines(lines, 'NEWEST_FIRST').map((line) => line.balance),
    [11000, 15000, 10000],
  );
  assert.deepEqual(orderedLines(lines, 'OLDEST_FIRST'), lines);
  assert.deepEqual(
    lines.map((line) => line.balance),
    [10000, 15000, 11000],
    "the period's lines are not reordered in place",
  );
  assert.deepEqual(statementSettingsInput.parse({ order: 'OLDEST_FIRST', disclaimer: '  Terms apply.  ' }), {
    order: 'OLDEST_FIRST',
    disclaimer: 'Terms apply.',
  });
  assert.deepEqual(statementSettingsInput.parse({ order: 'NEWEST_FIRST', disclaimer: ' ' }), {
    order: 'NEWEST_FIRST',
    disclaimer: null,
  });
  for (const bad of [
    { order: 'BY_DATE', disclaimer: null },
    { order: 'NEWEST_FIRST', disclaimer: 'x'.repeat(5001) },
    { order: 'NEWEST_FIRST' },
  ])
    assert.throws(() => statementSettingsInput.parse(bad));
});
