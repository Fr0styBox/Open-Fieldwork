import assert from 'node:assert/strict';
import test from 'node:test';
import type { BusinessHours } from '../operations/company-settings';
import {
  availabilityDays,
  bookedJobTitle,
  bookingInput,
  bookingLabel,
  chooseMember,
  daySlots,
  earliestDate,
  inServiceArea,
  lastBookableDate,
  pickedServices,
  readHours,
  serviceAreaInput,
  weekdayOf,
  type DayContext,
  type FormService,
} from './booking-policy';

// The booking rules are described in docs/features/online-booking.md.
const weekdaysOnly: BusinessHours = {
  mon: { open: '09:00', close: '17:00' },
  tue: { open: '09:00', close: '17:00' },
  wed: { open: '09:00', close: '17:00' },
  thu: { open: '09:00', close: '17:00' },
  fri: { open: '09:00', close: '17:00' },
  sat: null,
  sun: null,
};
const at = (iso: string) => new Date(iso);

test('the service area is upper-case postal codes without spaces, and a trailing star covers a prefix', () => {
  const parsed = serviceAreaInput.parse({ codes: ['sw1a 1aa', '4110*', ' 411001 ', '4110*', ''] });
  assert.deepEqual(parsed, ['4110*', '411001', 'SW1A1AA'], 'normalized, without blanks or repeats, sorted');
  assert.equal(inServiceArea(parsed, '411 045'), true, 'the prefix covers 411045');
  assert.equal(inServiceArea(parsed, 'Sw1a 1aa'), true);
  assert.equal(inServiceArea(parsed, '411100'), false);
  assert.equal(inServiceArea(parsed, ''), false, 'no postal code is outside the area');
  assert.equal(inServiceArea([], '411001'), false);
  for (const bad of ['4*', '41*1', 'SW1A/1AA', '1234567890123'])
    assert.equal(serviceAreaInput.safeParse({ codes: [bad] }).success, false, bad);
  assert.equal(
    serviceAreaInput.safeParse({ codes: Array.from({ length: 501 }, (_, index) => String(100000 + index)) }).success,
    false,
    'at most 500 codes',
  );
});

test('booking settings are whole quarter hours, listed intervals and buffers, and distinct bookable members', () => {
  const good = {
    kind: 'ASSESSMENT',
    minutes: 60,
    interval: 30,
    earliestDays: 1,
    buffer: 30,
    approval: true,
    memberIds: ['u1', 'u2'],
  };
  assert.equal(bookingInput.safeParse(good).success, true);
  for (const [change, label] of [
    [{ minutes: 20 }, 'quarter hours'],
    [{ minutes: 735 }, '12 hours'],
    [{ interval: 45 }, 'interval'],
    [{ buffer: 15 }, 'buffer'],
    [{ earliestDays: 31 }, 'earliest'],
    [{ memberIds: [] }, 'a member'],
    [{ memberIds: ['u1', 'u1'] }, 'repeats'],
    [{ kind: 'JOB' }, 'a job booking form has services, not a duration'],
  ] as const)
    assert.equal(bookingInput.safeParse({ ...good, ...change }).success, false, label);
  assert.equal(readHours(null), null);
  assert.equal(
    readHours({ mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }),
    null,
    'hours that never open book nobody',
  );
  assert.deepEqual(readHours(weekdaysOnly), weekdaysOnly);
});

test('the earliest day counts open business days, and requests cover at most a fortnight inside the window', () => {
  assert.equal(weekdayOf('2026-10-16'), 'fri');
  assert.equal(earliestDate('2026-10-16', 0, weekdaysOnly), '2026-10-16', '0 allows today');
  assert.equal(earliestDate('2026-10-16', 1, weekdaysOnly), '2026-10-19', '1 business day after a Friday is Monday');
  assert.equal(earliestDate('2026-10-16', 2, weekdaysOnly), '2026-10-20');
  assert.equal(
    earliestDate('2026-10-16', 1, { ...weekdaysOnly, mon: null, tue: null, wed: null, thu: null, fri: null }),
    null,
  );
  assert.equal(lastBookableDate('2026-10-16'), '2026-12-15');
  assert.deepEqual(availabilityDays('2026-10-17', 30, '2026-10-19', '2026-10-25'), [
    '2026-10-19',
    '2026-10-20',
    '2026-10-21',
    '2026-10-22',
    '2026-10-23',
    '2026-10-24',
    '2026-10-25',
  ]);
  assert.equal(availabilityDays('2026-10-19', 30, '2026-10-19', '2026-12-15').length, 14);
});

test("times start at opening, repeat every interval, fit the member's hours and keep the buffer around busy work", () => {
  const context: DayContext = {
    timeZone: 'Asia/Kolkata',
    hours: weekdaysOnly,
    now: at('2026-10-17T06:00:00Z'),
    earliest: '2026-10-19',
    last: '2026-12-15',
    rules: { minutes: 60, interval: 30, earliestDays: 1, buffer: 30 },
    members: [
      { id: 'a', name: 'Asha', hours: null },
      { id: 'b', name: 'Bilal', hours: { ...weekdaysOnly, mon: { open: '13:00', close: '17:00' } } },
    ],
    // Asha has a visit 10:00–11:00 on Monday (04:30–05:30 UTC).
    busy: [{ userId: 'a', startAt: at('2026-10-19T04:30:00Z'), endAt: at('2026-10-19T05:30:00Z') }],
  };
  const slots = daySlots('2026-10-19', context);
  assert.deepEqual(
    slots.map((slot) => slot.time),
    ['11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00'],
    'the 30-minute buffer keeps 09:00–11:00 free of bookings, and the hour must end by 17:00',
  );
  assert.deepEqual(slots.find((slot) => slot.time === '12:30')!.userIds, ['a'], 'Bilal starts at 13:00');
  const one = slots.find((slot) => slot.time === '13:00')!;
  assert.deepEqual(
    [one.userIds, one.startAt.toISOString(), one.endAt.toISOString()],
    [['a', 'b'], '2026-10-19T07:30:00.000Z', '2026-10-19T08:30:00.000Z'],
  );
  assert.equal(chooseMember(one, '2026-10-19', context).id, 'b', 'the member with fewer booked minutes that day');
  assert.equal(chooseMember(one, '2026-10-19', { ...context, busy: [] }).id, 'a', 'then by name');
  assert.deepEqual(daySlots('2026-10-17', context), [], 'before the earliest day');
  assert.deepEqual(daySlots('2026-10-24', context), [], 'a closed Saturday');
  assert.deepEqual(daySlots('2026-12-16', context), [], 'after the last bookable day');
  const today = { ...context, earliest: '2026-10-19', now: at('2026-10-19T06:40:00Z') };
  assert.equal(daySlots('2026-10-19', today)[0].time, '12:30', "today's times must still be ahead (12:10 local)");
  assert.deepEqual(
    daySlots('2026-10-19', { ...context, rules: { ...context.rules, buffer: 0 } })
      .slice(0, 3)
      .map((slot) => slot.time),
    ['09:00', '11:00', '11:30'],
    'without a buffer the hour after the visit is free',
  );
});

test('a daylight-saving gap skips the missing time, and labels read in the company zone', () => {
  const sunday = { ...weekdaysOnly, sun: { open: '01:00', close: '05:00' } };
  const context: DayContext = {
    timeZone: 'America/New_York',
    hours: sunday,
    now: at('2026-03-01T00:00:00Z'),
    earliest: '2026-03-01',
    last: '2026-04-30',
    rules: { minutes: 60, interval: 60, earliestDays: 0, buffer: 0 },
    members: [{ id: 'a', name: 'Asha', hours: null }],
    busy: [],
  };
  assert.deepEqual(
    daySlots('2026-03-08', context).map((slot) => slot.time),
    ['01:00', '03:00', '04:00'],
    '02:00 does not exist that night',
  );
  assert.equal(
    bookingLabel(at('2026-10-22T04:00:00Z'), 'Asia/Kolkata'),
    'Thursday, 22 October 2026 at 09:30 (Asia/Kolkata)',
  );
});

test('a job booking form lists copied services with their own duration, price and quantity range, and takes no approval', () => {
  const service = {
    productId: 'p1',
    name: 'Lawn mowing',
    minutes: 60,
    unitPriceCents: 4500,
    allowQuantity: true,
    minQuantity: 1,
    maxQuantity: 4,
  };
  const job = {
    kind: 'JOB',
    interval: 30,
    earliestDays: 1,
    buffer: 0,
    memberIds: ['u1'],
    services: [service, { name: '  Hedge trim ', minutes: 90, unitPriceCents: 3000, minQuantity: 5, maxQuantity: 9 }],
  };
  const parsed = bookingInput.parse(job);
  assert.equal(parsed.kind, 'JOB');
  if (parsed.kind !== 'JOB') return;
  assert.deepEqual(
    parsed.services[1],
    {
      productId: null,
      name: 'Hedge trim',
      description: null,
      minutes: 90,
      unitPriceCents: 3000,
      unitCostCents: 0,
      taxable: true,
      allowQuantity: false,
      minQuantity: 1,
      maxQuantity: 1,
    },
    'without a quantity choice the range is exactly 1',
  );
  for (const [change, label] of [
    [{ services: [] }, 'at least one service'],
    [{ services: [service, service] }, 'each catalog item once'],
    [{ services: [{ ...service, minutes: 20 }] }, 'quarter hours'],
    [{ services: [{ ...service, unitPriceCents: -1 }] }, 'no negative price'],
    [{ services: [{ ...service, minQuantity: 3, maxQuantity: 2 }] }, 'a range that ends before it starts'],
    [{ approval: true }, 'no approval on job forms'],
    [{ minutes: 60 }, 'no fixed duration on job forms'],
  ] as const)
    assert.equal(bookingInput.safeParse({ ...job, ...change }).success, false, label);
});

test("the services a client picks set the appointment's length and the job's lines, within each service's range and 12 hours", () => {
  const services: FormService[] = [
    {
      id: 'mow',
      name: 'Lawn mowing',
      minutes: 60,
      unitPriceCents: 4500,
      unitCostCents: 1000,
      taxable: true,
      allowQuantity: true,
      minQuantity: 1,
      maxQuantity: 4,
    },
    {
      id: 'trim',
      name: 'Hedge trim',
      minutes: 90,
      unitPriceCents: 3000,
      unitCostCents: 0,
      taxable: false,
      allowQuantity: false,
      minQuantity: 1,
      maxQuantity: 1,
    },
  ];
  const picked = pickedServices(services, [
    { id: 'trim', quantity: 1 },
    { id: 'mow', quantity: 2 },
  ]);
  assert.ok(!('problem' in picked));
  if ('problem' in picked) return;
  assert.equal(picked.minutes, 210, '2 × 60 + 90 minutes');
  assert.deepEqual(
    picked.lines.map((line) => [line.name, line.quantity]),
    [
      ['Lawn mowing', 2],
      ['Hedge trim', 1],
    ],
    "in the form's order",
  );
  const problem = (picks: { id: string; quantity: number }[]) => {
    const result = pickedServices(services, picks);
    return 'problem' in result ? result.problem : null;
  };
  assert.equal(problem([]), 'Choose at least one service');
  assert.equal(
    problem([
      { id: 'mow', quantity: 1 },
      { id: 'mow', quantity: 1 },
    ]),
    'Choose each service once',
  );
  assert.equal(problem([{ id: 'gone', quantity: 1 }]), 'That service is no longer offered');
  assert.equal(problem([{ id: 'mow', quantity: 5 }]), 'Book 1–4 of Lawn mowing');
  assert.equal(problem([{ id: 'trim', quantity: 2 }]), 'Hedge trim is booked one at a time');
  assert.equal(
    problem([
      { id: 'mow', quantity: 4 },
      { id: 'trim', quantity: 1 },
    ]),
    null,
    '5 h 30 min fits',
  );
  assert.equal(
    Object.hasOwn(
      pickedServices(
        [{ ...services[0], minutes: 720 }, services[1]],
        [
          { id: 'mow', quantity: 1 },
          { id: 'trim', quantity: 1 },
        ],
      ),
      'problem',
    ),
    true,
    'more than 12 hours is refused',
  );
  assert.deepEqual(
    [
      bookedJobTitle(['Lawn mowing']),
      bookedJobTitle(['Lawn mowing', 'Hedge trim']),
      bookedJobTitle(['Lawn mowing', 'Hedge trim', 'Weeding', 'Edging']),
    ],
    ['Lawn mowing', 'Lawn mowing, Hedge trim', 'Lawn mowing and 3 more'],
  );
  assert.equal(bookedJobTitle(['x'.repeat(130)]).length, 120);
});
