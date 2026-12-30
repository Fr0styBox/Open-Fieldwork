import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { appliesTo, customFieldTargets, customValue, transfersTo } from './custom-fields';

test('Transferable values only flow forward through the workflow', () => {
  // Team fields never transfer.
  assert.deepEqual(transfersTo, {
    CLIENT: [],
    PROPERTY: ['QUOTE', 'JOB', 'INVOICE'],
    QUOTE: ['JOB', 'INVOICE'],
    JOB: ['INVOICE'],
    INVOICE: [],
    TEAM: [],
  });
  assert.deepEqual(
    customFieldTargets.filter((entity) => appliesTo({ target: 'TEAM', transferable: true }, entity)),
    ['TEAM'],
    'even a transferable flag would not move a team value',
  );
  const shown = (target: (typeof customFieldTargets)[number], transferable: boolean) =>
    customFieldTargets.filter((entity) => appliesTo({ target, transferable }, entity));
  assert.deepEqual(shown('PROPERTY', true), ['PROPERTY', 'QUOTE', 'JOB', 'INVOICE']);
  assert.deepEqual(shown('QUOTE', true), ['QUOTE', 'JOB', 'INVOICE']);
  assert.deepEqual(shown('JOB', true), ['JOB', 'INVOICE']);
  for (const target of customFieldTargets)
    assert.deepEqual(shown(target, false), [target], `${target} fields stay on their own records`);
});

test("Values must fit the field's type", () => {
  assert.equal(customValue('BOOLEAN', null, false), false);
  assert.equal(customValue('NUMBER', null, 2.5), 2.5);
  assert.equal(customValue('TEXT', null, '  Gate 4417  '), 'Gate 4417');
  assert.equal(customValue('DROPDOWN', ['Front gate', 'Side lane'], 'Side lane'), 'Side lane');
  assert.deepEqual(customValue('AREA', null, { length: 30, width: 12.5 }), { length: 30, width: 12.5 });
  for (const [type, options, value] of [
    ['BOOLEAN', null, 'true'],
    ['NUMBER', null, '2'],
    ['NUMBER', null, Number.POSITIVE_INFINITY],
    ['TEXT', null, '   '],
    ['TEXT', null, 'x'.repeat(2001)],
    ['DROPDOWN', ['Front gate'], 'Back door'],
    ['DROPDOWN', null, 'Front gate'],
    ['AREA', null, { length: -1, width: 2 }],
    ['AREA', null, { length: 1 }],
    ['AREA', null, { length: 1, width: 2, depth: 3 }],
    ['AREA', null, 5],
  ] as const)
    assert.throws(
      () => customValue(type, options as string[] | null, value),
      /does not fit/,
      `${type} ${JSON.stringify(value)}`,
    );
});
