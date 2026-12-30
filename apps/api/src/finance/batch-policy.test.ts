import assert from 'node:assert/strict';
import test from 'node:test';
import { batchInputSchema, sumChargeTotals, type ChargeTotals } from './batch-policy';
import { calculateMoney } from '../common/money';
import {
  billingRecipientsForProperties,
  excludedBillingRecipientsForProperties,
  type BillingClient,
  type BillingContact,
} from '../crm/contact-policy';

// Independent checks of the explicit Open Fieldwork contract for batch discount, tax-rounding and recipient behavior.
const money = (subtotalCents: number, discountCents = 0, taxCents = 0): ChargeTotals => ({
  subtotalCents,
  discountCents,
  taxCents,
  totalCents: subtotalCents - discountCents + taxCents,
});
const oneOff = (jobId = 'job-a') => ({ jobId, kind: 'ONE_OFF' as const });
const input = (selections: unknown[], changes: Record<string, unknown> = {}) => ({
  selectionMode: 'EXPLICIT_JOBS',
  selections,
  ...changes,
});
const valid = (value: unknown) => assert.equal(batchInputSchema.safeParse(value).success, true, JSON.stringify(value));
const invalid = (value: unknown) =>
  assert.equal(batchInputSchema.safeParse(value).success, false, JSON.stringify(value));
const ref = (id: string) => ({ id, version: 1 });
const period = (start = '2026-01-01T00:00:00Z', end = '2026-02-01T00:00:00Z') => ({
  periodStart: start,
  periodEnd: end,
});
const contact = (id: string, properties: string[] = [], changes: Partial<BillingContact> = {}): BillingContact => ({
  id,
  name: id,
  email: `${id}@example.invalid`,
  active: true,
  isBillingContact: true,
  properties: properties.map((propertyId) => ({ propertyId })),
  ...changes,
});
const client = (contacts: BillingContact[], email: string | null = null): BillingClient => ({
  name: 'Synthetic client',
  email,
  contacts,
});

test('batch source totals preserve independently rounded taxes instead of pooling taxable bases', () => {
  const sources = [money(5, 0, 1), money(5, 0, 1)];
  assert.deepEqual(sumChargeTotals(sources), money(10, 0, 2));
  assert.equal(calculateMoney([{ name: 'Pooled', quantity: 1, unitPriceCents: 10 }], 1000).totalCents, 11);
  assert.equal(sumChargeTotals(sources).totalCents, 12);
  assert.deepEqual(sumChargeTotals([...sources].reverse()), sumChargeTotals(sources));
});

test('batch preserves source discounts when taxable and non-taxable jobs combine', () => {
  const taxable = calculateMoney(
    [{ name: 'Taxable work', quantity: 1, unitPriceCents: 10000, taxable: true }],
    1000,
    5000,
  );
  const nonTaxable = calculateMoney(
    [{ name: 'Non-taxable work', quantity: 1, unitPriceCents: 10000, taxable: false }],
    1000,
  );
  assert.deepEqual(sumChargeTotals([taxable, nonTaxable]), {
    subtotalCents: 20000,
    discountCents: 5000,
    taxCents: 500,
    totalCents: 15500,
  });
  assert.equal(
    calculateMoney(
      [
        { name: 'Taxable', quantity: 1, unitPriceCents: 10000, taxable: true },
        { name: 'Non-taxable', quantity: 1, unitPriceCents: 10000, taxable: false },
      ],
      1000,
      5000,
    ).totalCents,
    16000,
  );
});

test('batch accepts zero amounts and exact component bounds without mutating source snapshots', () => {
  const sources = Object.freeze([
    Object.freeze(money(1000000000, 1000000000)),
    Object.freeze(money(1000000000, 1000000000)),
  ]);
  assert.deepEqual(sumChargeTotals([...sources]), money(2000000000, 2000000000));
  assert.deepEqual(sumChargeTotals([money(0)]), money(0));
  assert.deepEqual(sumChargeTotals([]), money(0));
  assert.deepEqual(sumChargeTotals([money(1999999999, 0, 1)]), money(1999999999, 0, 1));
});

test('batch rejects overflow of any component even when net total is small', () => {
  assert.throws(() => sumChargeTotals([money(2000000000, 2000000000), money(1, 1)]));
  assert.throws(() => sumChargeTotals([money(0, 0, 2000000000), money(0, 0, 1)]));
  assert.throws(() => sumChargeTotals([money(2000000000), money(1)]));
  assert.throws(() => sumChargeTotals([money(2000000001, 2000000001)]));
});

test('batch rejects negative, fractional, unsafe, missing and non-finite source components', () => {
  for (const key of ['subtotalCents', 'discountCents', 'taxCents', 'totalCents'] as const) {
    for (const value of [-1, 0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      assert.throws(() => sumChargeTotals([{ ...money(100), [key]: value } as ChargeTotals]), `${key}: ${value}`);
    }
  }
});

test('batch rejects source inconsistencies that would cancel out in aggregate', () => {
  assert.throws(() =>
    sumChargeTotals([
      { ...money(100), totalCents: 99 },
      { ...money(100), totalCents: 101 },
    ]),
  );
  assert.throws(() => sumChargeTotals([{ subtotalCents: 100, discountCents: 101, taxCents: 1, totalCents: 0 }]));
});

test('batch permits each explicit source shape and requires due references per charge', () => {
  valid(
    input([oneOff(), { jobId: 'b', kind: 'PER_VISIT' }, { jobId: 'c', kind: 'FIXED_PERIOD', periods: [period()] }]),
  );
  valid(input([{ ...oneOff(), reminders: [ref('r')] }], { selectionMode: 'DUE_REMINDERS' }));
  invalid(input([oneOff()], { selectionMode: 'DUE_REMINDERS' }));
  invalid(input([{ jobId: 'b', kind: 'PER_VISIT', visitIds: ['v'] }], { selectionMode: 'DUE_REMINDERS' }));
  invalid(
    input(
      [
        {
          jobId: 'c',
          kind: 'FIXED_PERIOD',
          periods: [{ ...period(), reminders: [ref('r')] }, period('2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z')],
        },
      ],
      { selectionMode: 'DUE_REMINDERS' },
    ),
  );
});

test('batch rejects unknown fields recursively rather than trusting submitted amounts or identity', () => {
  invalid(input([oneOff()], { companyId: 'foreign' }));
  invalid(input([{ ...oneOff(), totalCents: 1 }]));
  invalid(input([{ ...oneOff(), reminders: [{ ...ref('r'), jobId: 'other' }] }]));
  invalid(
    input([
      {
        jobId: 'b',
        kind: 'PER_VISIT',
        visitIds: ['v'],
        completeVisits: [{ id: 'v', completeAnyway: true, actorId: 'other' }],
      },
    ]),
  );
  invalid(input([{ jobId: 'c', kind: 'FIXED_PERIOD', periods: [{ ...period(), taxBps: 0 }] }]));
  invalid(input([{ ...oneOff(), visitIds: ['v'] }]));
});

test('batch bounds jobs and refuses duplicate jobs regardless of source kind', () => {
  valid(input(Array.from({ length: 25 }, (_, i) => oneOff(`job-${i}`))));
  invalid(input(Array.from({ length: 26 }, (_, i) => oneOff(`job-${i}`))));
  invalid(input([]));
  invalid(input([oneOff(), { jobId: 'job-a', kind: 'PER_VISIT' }]));
  invalid(input([oneOff('')]));
  invalid(input([oneOff('a'.repeat(101))]));
});

test('batch reminder references are positive versions and unique across jobs and periods', () => {
  invalid(input([{ ...oneOff(), reminders: [{ id: 'r', version: 0 }] }]));
  invalid(input([{ ...oneOff(), reminders: [{ id: 'r', version: 1.5 }] }]));
  invalid(input([{ ...oneOff(), reminders: [ref('r'), ref('r')] }]));
  invalid(
    input([
      { ...oneOff(), reminders: [ref('r')] },
      { ...oneOff('b'), reminders: [ref('r')] },
    ]),
  );
  invalid(
    input([
      {
        jobId: 'c',
        kind: 'FIXED_PERIOD',
        periods: [
          { ...period(), reminders: [ref('r')] },
          { ...period(), reminders: [ref('r')] },
        ],
      },
    ]),
  );
  valid(input([{ ...oneOff(), reminders: Array.from({ length: 100 }, (_, i) => ref(`r-${i}`)) }]));
  invalid(
    input([
      { ...oneOff(), reminders: Array.from({ length: 100 }, (_, i) => ref(`r-${i}`)) },
      { ...oneOff('b'), reminders: [ref('extra')] },
    ]),
  );
});

test('batch completion requires an exact selected visit and explicit boolean acknowledgment', () => {
  const selection = { jobId: 'b', kind: 'PER_VISIT', visitIds: ['v'] };
  valid(input([{ ...selection, completeVisits: [{ id: 'v', completeAnyway: false }] }]));
  valid(input([{ ...selection, completeVisits: [{ id: 'v', completeAnyway: true }] }]));
  invalid(input([{ ...selection, completeVisits: [{ id: 'v' }] }]));
  invalid(input([{ ...selection, completeVisits: [{ id: 'other', completeAnyway: true }] }]));
  invalid(
    input([
      {
        ...selection,
        completeVisits: [
          { id: 'v', completeAnyway: true },
          { id: 'v', completeAnyway: false },
        ],
      },
    ]),
  );
  invalid(input([{ jobId: 'b', kind: 'PER_VISIT', completeVisits: [{ id: 'v', completeAnyway: true }] }]));
  invalid(input([{ ...selection, visitIds: ['v', 'v'] }]));
});

test('batch bounds explicit visit lists per job and across the operation', () => {
  const visits = (jobId: string, count: number) => ({
    jobId,
    kind: 'PER_VISIT',
    visitIds: Array.from({ length: count }, (_, i) => `${jobId}-v-${i}`),
  });
  valid(input([visits('a', 52)]));
  invalid(input([visits('a', 53)]));
  invalid(input([visits('a', 0)]));
  valid(input([visits('a', 50), visits('b', 50), visits('c', 50), visits('d', 50)]));
  invalid(input([visits('a', 51), visits('b', 50), visits('c', 50), visits('d', 50)]));
});

test('batch intervals use elapsed instants, allow 366 days and reject reversed or oversized spans', () => {
  const fixed = (value: unknown) => input([{ jobId: 'c', kind: 'FIXED_PERIOD', periods: [value] }]);
  valid(fixed(period('2028-01-01T00:00:00Z', '2029-01-01T00:00:00Z')));
  invalid(fixed(period('2028-01-01T00:00:00Z', '2029-01-01T00:00:00.001Z')));
  invalid(fixed(period('2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')));
  invalid(fixed(period('2026-02-01T00:00:00Z', '2026-01-01T00:00:00Z')));
  valid(fixed(period('2026-03-08T00:00:00-05:00', '2026-03-09T00:00:00-04:00')));
  invalid(fixed(period('2026-01-01', '2026-02-01')));
  invalid(fixed(period('2026-02-30T00:00:00Z', '2026-03-01T00:00:00Z')));
});

test('batch due dates require explicit valid timezone offsets and request mode is mandatory', () => {
  valid(input([oneOff()], { dueAt: '2026-10-15T00:00:00+05:30' }));
  invalid(input([oneOff()], { dueAt: '2026-10-15' }));
  invalid(input([oneOff()], { dueAt: '2026-10-15T00:00:00' }));
  invalid(input([oneOff()], { selectionMode: 'ALL' }));
  invalid({ selections: [oneOff()] });
});

test('batch recipients require every included property while preserving primary and global identities', () => {
  const data = client(
    [contact('global'), contact('a', ['a']), contact('b', ['b']), contact('both', ['a', 'b', 'c'])],
    'primary@example.invalid',
  );
  const result = billingRecipientsForProperties(data, ['a', 'b']);
  assert.deepEqual(
    result.map((r) => r.contactId ?? r.source),
    ['PRIMARY', 'global', 'both'],
  );
  assert.deepEqual(billingRecipientsForProperties(data, ['b', 'a', 'a']), result);
  assert.deepEqual(
    billingRecipientsForProperties(data, ['a']).map((r) => r.contactId ?? r.source),
    ['PRIMARY', 'global', 'a', 'both'],
  );
});

test('batch propertyless or unknown scope permits only global billing contacts', () => {
  const data = client([contact('global'), contact('scoped', ['a', 'b'])], 'primary@example.invalid');
  for (const scope of [[], [null], ['a', null]]) {
    assert.deepEqual(
      billingRecipientsForProperties(data, scope).map((r) => r.contactId ?? r.source),
      ['PRIMARY', 'global'],
    );
  }
});

test('batch checks recipient identity authorization before case-insensitive email deduplication', () => {
  const data = client([
    contact('unauthorized-first', ['a'], { email: 'shared@example.invalid' }),
    contact('authorized', ['a', 'b'], { email: ' Shared@Example.invalid ' }),
    contact('global-duplicate', [], { email: 'SHARED@example.invalid' }),
  ]);
  assert.deepEqual(billingRecipientsForProperties(data, ['a', 'b']), [
    { name: 'authorized', email: 'Shared@Example.invalid', source: 'CONTACT', contactId: 'authorized' },
  ]);
  assert.deepEqual(
    excludedBillingRecipientsForProperties(data, ['a', 'b']).map((r) => r.recipient.contactId),
    ['unauthorized-first'],
  );
});

test('batch recipient exclusions identify only otherwise valid unauthorized billing identities', () => {
  const data = client(
    [
      contact('allowed', ['a', 'b']),
      contact('not-all', ['a']),
      contact('inactive', ['a'], { active: false }),
      contact('not-billing', ['a'], { isBillingContact: false }),
      contact('invalid', ['a'], { email: 'not-an-email' }),
      contact('missing', ['a'], { email: null }),
      contact('invalid-global', [], { email: 'invalid' }),
    ],
    'invalid',
  );
  assert.deepEqual(
    billingRecipientsForProperties(data, ['a', 'b']).map((r) => r.contactId),
    ['allowed'],
  );
  assert.deepEqual(excludedBillingRecipientsForProperties(data, ['a', 'b']), [
    {
      recipient: { name: 'not-all', email: 'not-all@example.invalid', source: 'CONTACT', contactId: 'not-all' },
      reason: 'NOT_AUTHORIZED_FOR_ALL_PROPERTIES',
    },
  ]);
});

test('batch recipient projection strips property assignments and deduplicates primary email', () => {
  const data = client(
    [contact('same', ['a', 'b'], { email: 'primary@example.invalid' }), contact('other', ['a', 'b'])],
    ' Primary@Example.invalid ',
  );
  const before = JSON.stringify(data);
  const result = billingRecipientsForProperties(data, ['a', 'b']);
  assert.deepEqual(result, [
    { name: 'Synthetic client', email: 'Primary@Example.invalid', source: 'PRIMARY' },
    { name: 'other', email: 'other@example.invalid', source: 'CONTACT', contactId: 'other' },
  ]);
  assert.equal(JSON.stringify(data), before);
});
