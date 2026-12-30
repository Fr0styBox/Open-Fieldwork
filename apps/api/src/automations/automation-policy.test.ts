import assert from 'node:assert/strict';
import test from 'node:test';
import { conditionsHold, invoiceStatusOf, ruleInput, triggerAt, triggerLabel } from './automation-policy';

// The contract is docs/features/automations.md.
const kolkata = 'Asia/Kolkata';
const base = {
  title: 'Archive stale quotes',
  entity: 'QUOTE',
  event: 'SENT',
  timing: 'DAYS_AFTER',
  days: 30,
  conditions: [{ type: 'STATUS', op: 'IS', value: 'AWAITING_RESPONSE' }],
  action: { type: 'ARCHIVE_QUOTE' },
};

test('a rule pairs quote events with quote statuses and actions, within six conditions and 90 days', () => {
  assert.equal(ruleInput.safeParse(base).success, true);
  for (const [change, label] of [
    [{ event: 'PAID' }, 'quotes are sent or approved'],
    [{ entity: 'INVOICE', event: 'SENT' }, 'invoices are due or paid'],
    [{ days: 91 }, 'at most 90 days'],
    [{ days: null }, 'days after needs days'],
    [{ timing: 'MORNING' }, 'morning takes no days'],
    [{ conditions: Array.from({ length: 7 }, () => base.conditions[0]) }, 'six conditions'],
    [{ conditions: [{ type: 'STATUS', op: 'IS', value: 'PAID' }] }, 'a quote status'],
    [{ entity: 'INVOICE', event: 'DUE', conditions: [] }, 'only quotes can be archived'],
    [{ action: { type: 'NOTIFY', subject: 'Two\nlines', message: 'Hi' } }, 'a one-line subject'],
  ] as const)
    assert.equal(ruleInput.safeParse({ ...base, ...change }).success, false, label);
  assert.equal(
    ruleInput.safeParse({
      ...base,
      entity: 'INVOICE',
      event: 'PAID',
      timing: 'EVENING',
      days: null,
      conditions: [
        { type: 'STATUS', op: 'IS', value: 'PAID' },
        { type: 'CLIENT_TAG', op: 'INCLUDES', tagId: 't' },
        { type: 'LINE_ITEM', op: 'EXCLUDES', productId: 'p' },
      ],
      action: { type: 'NOTIFY', subject: 'Keep pets off the lawn', message: 'For 14 days.' },
    }).success,
    true,
  );
});

test('days-after rules fire at 08:00 local; morning and evening at the first such time at or after the event', () => {
  const iso = (value: Date) => value.toISOString();
  const sent = new Date('2026-10-17T15:00:00+05:30');
  assert.equal(
    iso(triggerAt(sent, 'DAYS_AFTER', 3, kolkata)),
    '2026-10-20T02:30:00.000Z',
    '08:00 IST three days later',
  );
  assert.equal(iso(triggerAt(sent, 'EVENING', null, kolkata)), '2026-10-17T13:30:00.000Z', '19:00 the same day');
  assert.equal(
    iso(triggerAt(sent, 'MORNING', null, kolkata)),
    '2026-10-18T02:30:00.000Z',
    'already past 08:00: the next morning',
  );
  assert.equal(
    iso(triggerAt(new Date('2026-10-17T21:00:00+05:30'), 'EVENING', null, kolkata)),
    '2026-10-18T13:30:00.000Z',
  );
  assert.equal(
    iso(triggerAt(new Date('2026-10-17T00:00:00+05:30'), 'MORNING', null, kolkata)),
    '2026-10-17T02:30:00.000Z',
    'a due date counts from its own morning',
  );
  assert.equal(
    iso(triggerAt(new Date('2026-10-31T10:00:00Z'), 'DAYS_AFTER', 1, 'America/New_York')),
    '2026-11-01T13:00:00.000Z',
    '08:00 EST on the day clocks fall back (UTC-5), not 07:00',
  );
  assert.equal(
    iso(triggerAt(new Date('2026-03-07T15:00:00Z'), 'DAYS_AFTER', 1, 'America/New_York')),
    '2026-03-08T12:00:00.000Z',
    '08:00 EDT on the day clocks spring forward (UTC-4)',
  );
});

test('conditions combine status, client tags and line items; invoice statuses read as Due or Paid', () => {
  const facts = { status: 'AWAITING_RESPONSE', tagIds: new Set(['vip']), lineNames: new Set(['lawn fertiliser']) };
  assert.equal(conditionsHold([], facts), true, 'no conditions');
  assert.equal(
    conditionsHold(
      [
        { type: 'STATUS', op: 'IS', value: 'AWAITING_RESPONSE' },
        { type: 'CLIENT_TAG', op: 'INCLUDES', tagId: 'vip' },
      ],
      facts,
    ),
    true,
  );
  assert.equal(conditionsHold([{ type: 'STATUS', op: 'IS_NOT', value: 'AWAITING_RESPONSE' }], facts), false);
  assert.equal(conditionsHold([{ type: 'CLIENT_TAG', op: 'EXCLUDES', tagId: 'vip' }], facts), false);
  assert.equal(
    conditionsHold([{ type: 'LINE_ITEM', op: 'INCLUDES', productId: 'p', productName: ' Lawn Fertiliser ' }], facts),
    true,
    'names match ignoring case',
  );
  assert.equal(
    conditionsHold([{ type: 'LINE_ITEM', op: 'INCLUDES', productId: 'gone' }], facts),
    false,
    'a product that no longer exists never matches',
  );
  assert.equal(conditionsHold([{ type: 'LINE_ITEM', op: 'EXCLUDES', productId: 'gone' }], facts), true);
  assert.deepEqual(['ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID'].map(invoiceStatusOf), ['DUE', 'DUE', 'PAID', 'VOID']);
  assert.deepEqual(
    [
      triggerLabel(base as never),
      triggerLabel({ entity: 'INVOICE', event: 'DUE', timing: 'MORNING', days: null }),
      triggerLabel({ entity: 'QUOTE', event: 'APPROVED', timing: 'DAYS_AFTER', days: 1 }),
    ],
    ['30 days after quotes are sent', 'The morning invoices are due', '1 day after quotes are approved'],
  );
});
