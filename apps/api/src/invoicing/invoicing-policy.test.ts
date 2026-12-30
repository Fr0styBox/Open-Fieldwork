import assert from 'node:assert/strict';
import test from 'node:test';
import {
  businessDate,
  coverageWindow,
  customInput,
  generateInvoicingDates,
  generateInvoicingWindows,
  monthEnd,
  OPEN_ENDED_HORIZON_DAYS,
  openEndedThrough,
  planInput,
  type Custom,
  type PlanInput,
} from './invoicing-policy';

// These tests verify Open Fieldwork's bounded invoicing-plan contract.
const calendar = (startDate: string, endDate: string, custom?: Custom): PlanInput =>
  planInput.parse({
    version: 0,
    mode: custom ? 'CUSTOM' : 'MONTH_END',
    startDate,
    endDate,
    ...(custom ? { custom } : {}),
  });
const dates = (start: string, end: string, custom?: Custom) => generateInvoicingDates(calendar(start, end, custom));
const hours = (window: ReturnType<typeof coverageWindow>) =>
  (Number(window.periodEnd) - Number(window.periodStart)) / 3_600_000;

test('invoicing business dates require real, padded dates inside the supported years', () => {
  for (const value of ['1900-01-01', '2000-02-29', '2028-02-29', '2200-12-31'])
    assert.equal(businessDate.safeParse(value).success, true, value);
  for (const value of [
    '1899-12-31',
    '2201-01-01',
    '1900-02-29',
    '2100-02-29',
    '2026-02-29',
    '2026-04-31',
    '2026-1-01',
    '2026-01-1',
    '2026-01-01T00:00Z',
    ' 2026-01-01',
    '',
  ])
    assert.equal(businessDate.safeParse(value).success, false, value);
});

test('custom invoicing selectors reject cross-unit fields, duplicates and invalid bounds', () => {
  const valid = [
    { unit: 'DAY', interval: 365 },
    { unit: 'WEEK', interval: 52, weekdays: [0, 6] },
    { unit: 'MONTH', interval: 60, monthDays: [1, 31, 'LAST'] },
    { unit: 'MONTH', interval: 1, ordinalWeekdays: [{ ordinal: 4, weekday: 6 }] },
    { unit: 'YEAR', interval: 5, months: [1, 12], monthDays: [29] },
    { unit: 'YEAR', interval: 1, months: [2], ordinalWeekdays: [{ ordinal: 1, weekday: 0 }] },
  ];
  for (const value of valid) assert.equal(customInput.safeParse(value).success, true, JSON.stringify(value));
  const invalid = [
    { unit: 'DAY', interval: 0 },
    { unit: 'DAY', interval: 366 },
    { unit: 'DAY', interval: 1.5 },
    { unit: 'DAY', interval: 1, weekdays: [1] },
    { unit: 'WEEK', interval: 53, weekdays: [1] },
    { unit: 'WEEK', interval: 1 },
    { unit: 'WEEK', interval: 1, weekdays: [] },
    { unit: 'WEEK', interval: 1, weekdays: [1, 1] },
    { unit: 'WEEK', interval: 1, weekdays: [-1] },
    { unit: 'WEEK', interval: 1, weekdays: [7] },
    { unit: 'WEEK', interval: 1, weekdays: [1], monthDays: [1] },
    { unit: 'MONTH', interval: 61, monthDays: [1] },
    { unit: 'MONTH', interval: 1 },
    { unit: 'MONTH', interval: 1, monthDays: [0] },
    { unit: 'MONTH', interval: 1, monthDays: [32] },
    { unit: 'MONTH', interval: 1, monthDays: ['LAST', 'LAST'] },
    { unit: 'MONTH', interval: 1, monthDays: [1], ordinalWeekdays: [{ ordinal: 1, weekday: 0 }] },
    { unit: 'MONTH', interval: 1, ordinalWeekdays: [{ ordinal: 5, weekday: 1 }] },
    {
      unit: 'MONTH',
      interval: 1,
      ordinalWeekdays: [
        { ordinal: 1, weekday: 1 },
        { ordinal: 1, weekday: 1 },
      ],
    },
    { unit: 'MONTH', interval: 1, monthDays: [1], months: [1] },
    { unit: 'YEAR', interval: 6, months: [1], monthDays: [1] },
    { unit: 'YEAR', interval: 1, monthDays: [1] },
    { unit: 'YEAR', interval: 1, months: [0], monthDays: [1] },
    { unit: 'YEAR', interval: 1, months: [13], monthDays: [1] },
    { unit: 'YEAR', interval: 1, months: [2, 2], monthDays: [1] },
    { unit: 'YEAR', interval: 1, months: [2], monthDays: [1], weekdays: [1] },
    { unit: 'DAY', interval: 1, arbitrary: 'unrecognized' },
  ];
  for (const value of invalid) assert.equal(customInput.safeParse(value).success, false, JSON.stringify(value));
});

test('plan input separates event modes from finite calendar ranges and rejects unknown fields', () => {
  for (const mode of ['NONE', 'AFTER_VISIT', 'ON_CLOSE'] as const) {
    assert.equal(planInput.safeParse({ version: 0, mode }).success, true);
    assert.deepEqual(generateInvoicingDates({ mode }), []);
    assert.equal(planInput.safeParse({ version: 0, mode, endDate: '2026-10-31' }).success, false);
    assert.equal(planInput.safeParse({ version: 0, mode, custom: { unit: 'DAY', interval: 1 } }).success, false);
  }
  assert.equal(planInput.safeParse({ version: 3, mode: 'ON_CLOSE', startDate: '2026-10-15' }).success, true);
  for (const mode of ['NONE', 'AFTER_VISIT'])
    assert.equal(planInput.safeParse({ version: 0, mode, startDate: '2026-10-15' }).success, false);
  for (const value of [
    { version: -1, mode: 'NONE' },
    { version: 0.1, mode: 'NONE' },
    { version: 0, mode: 'NONE', companyId: 'foreign' },
    // A calendar plan without an end date is valid (see below); without a start it is not.
    { version: 0, mode: 'MONTH_END' },
    { version: 0, mode: 'CUSTOM', startDate: '2026-10-01', endDate: '2026-10-31' },
    {
      version: 0,
      mode: 'MONTH_END',
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      custom: { unit: 'DAY', interval: 1 },
    },
  ])
    assert.equal(planInput.safeParse(value).success, false, JSON.stringify(value));
});

test('month ends use Gregorian month lengths including leap-century exceptions', () => {
  const examples = {
    '2026-01-15': '2026-01-31',
    '2026-02-01': '2026-02-28',
    '2028-02-01': '2028-02-29',
    '2000-02-01': '2000-02-29',
    '2100-02-01': '2100-02-28',
    '2026-04-01': '2026-04-30',
    '2026-12-31': '2026-12-31',
  };
  for (const [input, expected] of Object.entries(examples)) assert.equal(monthEnd(input), expected);
});

test('month-end generation clips inclusive ranges and never invents a final partial-month date', () => {
  assert.deepEqual(dates('2026-10-15', '2027-04-30'), [
    '2026-10-31',
    '2026-11-30',
    '2026-12-31',
    '2027-01-31',
    '2027-02-28',
    '2027-03-31',
    '2027-04-30',
  ]);
  assert.deepEqual(dates('2026-10-31', '2026-12-15'), ['2026-10-31', '2026-11-30']);
  assert.deepEqual(dates('2028-02-29', '2028-02-29'), ['2028-02-29']);
  assert.throws(() => dates('2026-02-01', '2026-02-27'), /No reminder dates/);
});

test('daily cadence is anchored to the explicit start and crosses leap days and years', () => {
  assert.deepEqual(dates('2028-02-27', '2028-03-04', { unit: 'DAY', interval: 2 }), [
    '2028-02-27',
    '2028-02-29',
    '2028-03-02',
    '2028-03-04',
  ]);
  assert.deepEqual(dates('2026-12-30', '2027-01-03', { unit: 'DAY', interval: 3 }), ['2026-12-30', '2027-01-02']);
});

test('weekly intervals anchor to Sunday weeks rather than elapsed seven-day blocks', () => {
  assert.deepEqual(dates('2026-10-15', '2026-11-10', { unit: 'WEEK', interval: 2, weekdays: [4, 0] }), [
    '2026-10-15',
    '2026-10-25',
    '2026-10-29',
    '2026-11-08',
  ]);
  assert.deepEqual(dates('2026-12-31', '2027-01-12', { unit: 'WEEK', interval: 1, weekdays: [2, 0] }), [
    '2027-01-03',
    '2027-01-05',
    '2027-01-10',
    '2027-01-12',
  ]);
});

test('monthly day selectors skip absent dates and deduplicate LAST matching a numbered day', () => {
  assert.deepEqual(dates('2026-01-20', '2026-05-31', { unit: 'MONTH', interval: 2, monthDays: [31, 15, 'LAST'] }), [
    '2026-01-31',
    '2026-03-15',
    '2026-03-31',
    '2026-05-15',
    '2026-05-31',
  ]);
  assert.deepEqual(dates('2026-01-01', '2026-04-30', { unit: 'MONTH', interval: 1, monthDays: [31] }), [
    '2026-01-31',
    '2026-03-31',
  ]);
  assert.deepEqual(dates('2028-02-01', '2028-03-31', { unit: 'MONTH', interval: 1, monthDays: [29, 'LAST'] }), [
    '2028-02-29',
    '2028-03-29',
    '2028-03-31',
  ]);
});

test('monthly ordinal weekdays are calendar occurrences, not last-week shortcuts', () => {
  assert.deepEqual(
    dates('2026-10-01', '2026-12-31', {
      unit: 'MONTH',
      interval: 1,
      ordinalWeekdays: [
        { ordinal: 4, weekday: 5 },
        { ordinal: 1, weekday: 1 },
      ],
    }),
    ['2026-10-05', '2026-10-23', '2026-11-02', '2026-11-27', '2026-12-07', '2026-12-25'],
  );
  // October has a fifth Friday; ordinal4 must not select October30.
});

test('yearly cadence respects selected months, year intervals and missing leap days', () => {
  assert.deepEqual(dates('2027-01-01', '2031-12-31', { unit: 'YEAR', interval: 1, months: [2], monthDays: [29] }), [
    '2028-02-29',
  ]);
  assert.deepEqual(
    dates('2025-11-20', '2029-12-31', { unit: 'YEAR', interval: 2, months: [12, 3], monthDays: [31, 'LAST'] }),
    ['2025-12-31', '2027-03-31', '2027-12-31', '2029-03-31', '2029-12-31'],
  );
  assert.deepEqual(
    dates('2026-01-01', '2030-12-31', {
      unit: 'YEAR',
      interval: 2,
      months: [11],
      ordinalWeekdays: [{ ordinal: 4, weekday: 4 }],
    }),
    ['2026-11-26', '2028-11-23', '2030-11-28'],
  );
});

test('calendar expansion enforces positive finite ranges, five years and at most 366 dates', () => {
  assert.throws(
    () => generateInvoicingDates({ mode: 'MONTH_END', startDate: '2026-02-30', endDate: '2026-03-31' }),
    /Invalid/,
  );
  assert.throws(() => dates('2026-04-01', '2026-03-31'), /Invalid/);
  assert.equal(dates('2026-07-15', '2031-07-15').length, 60);
  assert.throws(() => dates('2026-07-15', '2031-07-16'), /five calendar years/);
  assert.equal(dates('2028-02-29', '2033-02-28').at(-1), '2033-02-28');
  assert.throws(() => dates('2028-02-29', '2033-03-01'), /five calendar years/);
  assert.equal(dates('2028-01-01', '2028-12-31', { unit: 'DAY', interval: 1 }).length, 366);
  assert.throws(() => dates('2028-01-01', '2029-01-01', { unit: 'DAY', interval: 1 }), /366 occurrences/);
  assert.throws(
    () => dates('2026-02-01', '2026-02-28', { unit: 'MONTH', interval: 1, monthDays: [31] }),
    /No reminder dates/,
  );
});

test('generated service periods begin at explicit start and partition coverage without gaps', () => {
  const result = generateInvoicingWindows(calendar('2026-10-15', '2026-12-31'), 'UTC', '2026-11-30');
  assert.deepEqual(
    result.map(({ dueDate, coverageStartDate, coverageEndDate, past }) => ({
      dueDate,
      coverageStartDate,
      coverageEndDate,
      past,
    })),
    [
      { dueDate: '2026-10-31', coverageStartDate: '2026-10-15', coverageEndDate: '2026-11-01', past: true },
      { dueDate: '2026-11-30', coverageStartDate: '2026-11-01', coverageEndDate: '2026-12-01', past: false },
      { dueDate: '2026-12-31', coverageStartDate: '2026-12-01', coverageEndDate: '2027-01-01', past: false },
    ],
  );
  assert.equal(result[0]!.periodStart.toISOString(), '2026-10-15T00:00:00.000Z');
  assert.equal(result[2]!.periodEnd.toISOString(), '2027-01-01T00:00:00.000Z');
  for (let index = 1; index < result.length; index++)
    assert.equal(Number(result[index - 1]!.periodEnd), Number(result[index]!.periodStart));
});

test('retained coverage trims future windows without restarting cadence or changing the input', () => {
  const input = calendar('2026-10-15', '2026-12-31');
  const copy = structuredClone(input);
  const result = generateInvoicingWindows(input, 'UTC', '2026-10-15', '2026-11-15');
  assert.deepEqual(
    result.map(({ dueDate, coverageStartDate, coverageEndDate }) => [dueDate, coverageStartDate, coverageEndDate]),
    [
      ['2026-11-30', '2026-11-15', '2026-12-01'],
      ['2026-12-31', '2026-12-01', '2027-01-01'],
    ],
  );
  assert.deepEqual(generateInvoicingWindows(input, 'UTC', '2026-10-15', '2027-01-01'), []);
  assert.equal(generateInvoicingWindows(input, 'UTC', '2026-10-15', '2026-09-01')[0]!.coverageStartDate, '2026-10-15');
  assert.deepEqual(input, copy);
});

test('custom due dates produce consecutive windows with no inferred monthly proration', () => {
  const input = calendar('2026-10-01', '2026-11-30', { unit: 'MONTH', interval: 1, monthDays: [14, 28] });
  const result = generateInvoicingWindows(input, 'Asia/Kolkata', '2026-10-14');
  assert.deepEqual(
    result.map((row) => [row.dueDate, row.coverageStartDate, row.coverageEndDate, row.past]),
    [
      ['2026-10-14', '2026-10-01', '2026-10-15', false],
      ['2026-10-28', '2026-10-15', '2026-10-29', false],
      ['2026-11-14', '2026-10-29', '2026-11-15', false],
      ['2026-11-28', '2026-11-15', '2026-11-29', false],
    ],
  );
  assert.equal(result[0]!.periodStart.toISOString(), '2026-09-30T18:30:00.000Z');
  assert.equal(result[3]!.periodEnd.toISOString(), '2026-11-28T18:30:00.000Z');
});

test('coverage uses actual UTC instants across23-hour and25-hour company days', () => {
  const spring = coverageWindow('2026-03-08', '2026-03-09', 'America/New_York');
  assert.equal(spring.periodStart.toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(spring.periodEnd.toISOString(), '2026-03-09T04:00:00.000Z');
  assert.equal(hours(spring), 23);
  const autumn = coverageWindow('2026-11-01', '2026-11-02', 'America/New_York');
  assert.equal(autumn.periodStart.toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(autumn.periodEnd.toISOString(), '2026-11-02T05:00:00.000Z');
  assert.equal(hours(autumn), 25);
});

test('coverage handles quarter-hour offsets, half-hour DST and a nonexistent midnight', () => {
  const kathmandu = coverageWindow('2026-10-15', '2026-10-16', 'Asia/Kathmandu');
  assert.equal(kathmandu.periodStart.toISOString(), '2026-10-14T18:15:00.000Z');
  assert.equal(kathmandu.periodEnd.toISOString(), '2026-10-15T18:15:00.000Z');
  assert.equal(hours(coverageWindow('2026-04-05', '2026-04-06', 'Australia/Lord_Howe')), 24.5);
  assert.equal(hours(coverageWindow('2026-10-04', '2026-10-05', 'Australia/Lord_Howe')), 23.5);
  const midnightGap = coverageWindow('2018-11-04', '2018-11-05', 'America/Sao_Paulo');
  assert.equal(midnightGap.periodStart.toISOString(), '2018-11-04T03:00:00.000Z');
  assert.equal(midnightGap.periodEnd.toISOString(), '2018-11-05T02:00:00.000Z');
});

test('skipped local dates advance their boundary but reject zero-length service periods', () => {
  const previous = coverageWindow('2011-12-29', '2011-12-30', 'Pacific/Apia');
  assert.equal(previous.periodStart.toISOString(), '2011-12-29T10:00:00.000Z');
  assert.equal(previous.periodEnd.toISOString(), '2011-12-30T10:00:00.000Z');
  const after = coverageWindow('2011-12-30', '2012-01-01', 'Pacific/Apia');
  assert.equal(after.periodStart.toISOString(), '2011-12-30T10:00:00.000Z');
  assert.equal(after.periodEnd.toISOString(), '2011-12-31T10:00:00.000Z');
  assert.throws(() => coverageWindow('2011-12-30', '2011-12-31', 'Pacific/Apia'), /positive/);
  assert.throws(
    () =>
      generateInvoicingWindows(
        calendar('2011-12-29', '2011-12-31', { unit: 'DAY', interval: 1 }),
        'Pacific/Apia',
        '2011-12-29',
      ),
    /positive/,
  );
});

test('service coverage rejects invalid and oversized intervals including DST elapsed excess', () => {
  assert.equal(hours(coverageWindow('2028-01-01', '2029-01-01', 'UTC')), 366 * 24);
  assert.throws(() => coverageWindow('2028-01-01', '2029-01-02', 'UTC'), /366 elapsed days/);
  //366 local dates spanning one net extra DST hour exceed the elapsed-day cap.
  assert.throws(() => coverageWindow('2027-11-07', '2028-11-07', 'America/New_York'), /366 elapsed days/);
  for (const [start, end] of [
    ['2026-01-01', '2026-01-01'],
    ['2026-02-01', '2026-01-31'],
    ['2026-02-30', '2026-03-02'],
  ])
    assert.throws(() => coverageWindow(start!, end!, 'UTC'), /positive exclusive interval/);
  assert.throws(() => coverageWindow('2026-01-01', '2026-01-02', 'Invalid/Zone'));
});

test('long custom gaps fail at service-window preview even when date generation is finite', () => {
  const input = calendar('2026-01-01', '2030-12-31', { unit: 'YEAR', interval: 2, months: [12], monthDays: [31] });
  assert.deepEqual(generateInvoicingDates(input), ['2026-12-31', '2028-12-31', '2030-12-31']);
  assert.throws(() => generateInvoicingWindows(input, 'UTC', '2026-01-01'), /366 elapsed days/);
});

test('generated DST windows conserve the whole UTC interval and keep due labels date-only', () => {
  const result = generateInvoicingWindows(
    calendar('2026-03-07', '2026-03-09', { unit: 'DAY', interval: 1 }),
    'America/New_York',
    '2026-03-08',
  );
  assert.deepEqual(
    result.map((row) => [row.dueDate, hours(row), row.past]),
    [
      ['2026-03-07', 24, true],
      ['2026-03-08', 23, false],
      ['2026-03-09', 24, false],
    ],
  );
  assert.equal(
    result.reduce((total, row) => total + Number(row.periodEnd) - Number(row.periodStart), 0),
    Number(result[2]!.periodEnd) - Number(result[0]!.periodStart),
  );
  for (let index = 1; index < result.length; index++)
    assert.equal(Number(result[index - 1]!.periodEnd), Number(result[index]!.periodStart));
});

test('A calendar plan with no end date keeps a year of reminders and extends in the same rhythm', () => {
  assert.equal(planInput.safeParse({ version: 0, mode: 'MONTH_END', startDate: '2026-10-01' }).success, true);
  assert.equal(
    planInput.safeParse({
      version: 0,
      mode: 'CUSTOM',
      startDate: '2026-10-01',
      custom: { unit: 'WEEK', interval: 2, weekdays: [1] },
    }).success,
    true,
  );
  assert.equal(OPEN_ENDED_HORIZON_DAYS, 365);
  assert.deepEqual(
    [openEndedThrough('2026-10-01', '2026-10-19'), openEndedThrough('2027-03-01', '2026-10-19')],
    ['2027-10-19', '2028-02-29'],
    'a year after today, or after a later start',
  );
  // First a year from the start, then the next stretch from where the last window ended.
  const plan = { mode: 'MONTH_END' as const, startDate: '2026-10-15' };
  const first = generateInvoicingWindows(
    { ...plan, endDate: openEndedThrough(plan.startDate, '2026-10-15') },
    'UTC',
    '2026-10-15',
  );
  assert.deepEqual(
    [first.length, first[0]!.coverageStartDate, first.at(-1)!.dueDate],
    [12, '2026-10-15', '2027-09-30'],
  );
  const later = generateInvoicingWindows(
    { ...plan, endDate: openEndedThrough(plan.startDate, '2027-01-20') },
    'UTC',
    '2027-01-20',
    first.at(-1)!.coverageEndDate,
    true,
  );
  assert.deepEqual(
    [later.map((window) => window.dueDate), later[0]!.coverageStartDate],
    [['2027-10-31', '2027-11-30', '2027-12-31'], '2027-10-01'],
    'continues without a gap or overlap',
  );
  assert.deepEqual(
    generateInvoicingWindows(
      { ...plan, endDate: openEndedThrough(plan.startDate, '2026-10-15') },
      'UTC',
      '2026-10-15',
      first.at(-1)!.coverageEndDate,
      true,
    ),
    [],
    'nothing more is due yet',
  );
  // A rule anchored long ago keeps its fortnightly rhythm years later, past the five-year limit of a single range.
  const fortnightly = {
    mode: 'CUSTOM' as const,
    startDate: '2026-01-05',
    custom: { unit: 'WEEK' as const, interval: 2, weekdays: [1] },
  };
  const years = generateInvoicingWindows(
    { ...fortnightly, endDate: '2033-02-14' },
    'UTC',
    '2033-01-01',
    '2033-01-01',
    true,
  );
  assert.deepEqual(
    years.map((window) => window.dueDate),
    ['2033-01-10', '2033-01-24', '2033-02-07'],
  );
  assert.equal(years[0]!.coverageStartDate, '2033-01-01');
  assert.throws(
    () => generateInvoicingDates({ ...fortnightly, endDate: '2033-02-14' }),
    /five calendar years/,
    'a single finite range still has the limit',
  );
});
