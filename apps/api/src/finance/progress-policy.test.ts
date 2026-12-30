import assert from 'node:assert/strict';
import test from 'node:test';
import {
  installmentShare,
  lineDues,
  plannedTotal,
  quoteScheduleView,
  roundShare,
  scheduleAmounts,
  scheduleFits,
  scheduleProblems,
  scheduleView,
  type JobTotals,
  type ScheduleJob,
} from './progress-policy';

// The Open Fieldwork allocation contract in docs/features/progress-invoicing.md; these check that the
// installments always add up to the job exactly.

let seed = 20261016;
const random = (max: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % max;
};

test('percentages round half up, in whole cents', () => {
  assert.equal(roundShare(1001, 5000, 10000), 501);
  assert.equal(roundShare(999, 5000, 10000), 500);
  assert.equal(roundShare(100, 3333, 10000), 33);
  assert.equal(roundShare(0, 5000, 10000), 0);
  assert.equal(roundShare(2_000_000_000, 9999, 10000), 1_999_800_000);
  assert.equal(plannedTotal('PERCENT', 2500, 10001), 2500);
  assert.equal(plannedTotal('FIXED', 4321, 10001), 4321);
});

test('a schedule adds up to 100% or to the job total', () => {
  const percent = (...values: number[]) => ({
    kind: 'PERCENT' as const,
    installments: values.map((value, index) => ({ description: `P${index}`, value })),
  });
  const fixed = (...values: number[]) => ({
    kind: 'FIXED' as const,
    installments: values.map((value, index) => ({ description: `F${index}`, value })),
  });
  assert.deepEqual(scheduleProblems(percent(3000, 7000), 10000), []);
  assert.deepEqual(scheduleProblems(percent(3333, 3333, 3334), 100), []);
  assert.deepEqual(scheduleProblems(percent(3000, 6000), 10000), ['The percentages add up to 90%, not 100%.']);
  assert.deepEqual(scheduleProblems(percent(3050, 6000), 10000), ['The percentages add up to 90.50%, not 100%.']);
  assert.ok(scheduleProblems(percent(10000, 0), 10000).includes('Each installment is less than 100%.'));
  assert.deepEqual(scheduleProblems(fixed(2500, 7500), 10000), []);
  assert.deepEqual(scheduleProblems(fixed(2500, 7499), 10000), [
    'The installments add up to 99.99, not the job total of 100.00.',
  ]);
  assert.ok(
    scheduleProblems(percent(5000, 5000), 1).includes(
      'The job total is too small to split into this many installments.',
    ),
  );
});

test('an installment splits subtotal, discount and tax in proportion and balances exactly', () => {
  const remaining: JobTotals = { subtotalCents: 100000, discountCents: 10000, taxCents: 11700, totalCents: 101700 };
  const share = installmentShare(remaining, 30510, false)!;
  assert.deepEqual(share, { subtotalCents: 30000, discountCents: 3000, taxCents: 3510, totalCents: 30510 });
  assert.equal(share.subtotalCents - share.discountCents + share.taxCents, share.totalCents);
  assert.deepEqual(installmentShare(remaining, 0, true), { ...remaining }, 'the final installment bills what is left');
  assert.equal(installmentShare(remaining, 0, false), null);
  assert.equal(
    installmentShare(remaining, remaining.totalCents, false),
    null,
    'a non-final installment leaves something',
  );
  assert.equal(
    installmentShare({ ...remaining, totalCents: 0, subtotalCents: 0, discountCents: 0, taxCents: 0 }, 0, true),
    null,
    'nothing left',
  );
});

test('over many random jobs and schedules the invoices add up to the job exactly', () => {
  let checked = 0;
  for (let run = 0; run < 2000; run++) {
    const subtotal = 1 + random(5_000_000);
    const discount = random(3) === 0 ? 0 : random(subtotal + 1);
    const tax = random(4) === 0 ? 0 : Math.round((subtotal - discount) * (random(2500) / 10000));
    const job: JobTotals = {
      subtotalCents: subtotal,
      discountCents: discount,
      taxCents: tax,
      totalCents: subtotal - discount + tax,
    };
    const count = 2 + random(9);
    if (job.totalCents < count) continue;
    // Percentages above zero that add up to 100%.
    const cuts = new Set<number>();
    while (cuts.size < count - 1) cuts.add(1 + random(9999));
    const points = [0, ...[...cuts].sort((a, b) => a - b), 10000];
    const bps = points.slice(1).map((point, index) => point - points[index]);
    let remaining = { ...job };
    const invoices: JobTotals[] = [];
    let feasible = true;
    for (const [index, value] of bps.entries()) {
      const last = index === bps.length - 1;
      const target = last ? remaining.totalCents : plannedTotal('PERCENT', value, job.totalCents);
      if (!last && (target <= 0 || target > remaining.totalCents - (bps.length - 1 - index))) {
        feasible = false;
        break;
      }
      const share = installmentShare(remaining, target, last);
      assert.ok(share, `run ${run}: installment ${index + 1} splits`);
      assert.equal(share.subtotalCents - share.discountCents + share.taxCents, share.totalCents);
      for (const key of ['subtotalCents', 'discountCents', 'taxCents'] as const)
        assert.ok(share[key] >= 0 && share[key] <= remaining[key], `run ${run}: ${key} within what remains`);
      assert.ok(share.discountCents <= share.subtotalCents, `run ${run}: discount within subtotal`);
      invoices.push(share);
      remaining = {
        subtotalCents: remaining.subtotalCents - share.subtotalCents,
        discountCents: remaining.discountCents - share.discountCents,
        taxCents: remaining.taxCents - share.taxCents,
        totalCents: remaining.totalCents - share.totalCents,
      };
      assert.ok(remaining.discountCents <= remaining.subtotalCents, `run ${run}: what remains still balances`);
    }
    if (!feasible) continue;
    for (const key of ['subtotalCents', 'discountCents', 'taxCents', 'totalCents'] as const)
      assert.equal(
        invoices.reduce((sum, share) => sum + share[key], 0),
        job[key],
        `run ${run}: ${key} adds up`,
      );
    checked++;
  }
  assert.ok(checked > 1500, `${checked} complete schedules checked`);
});

test('line shares add up to the invoice subtotal and stay within each line', () => {
  assert.deepEqual(lineDues([{ totalCents: 100 }, { totalCents: 100 }, { totalCents: 100 }], 100), [33, 34, 33]);
  assert.deepEqual(lineDues([{ totalCents: 100000 }, { totalCents: -20000 }], 40000), [50000, -10000]);
  assert.deepEqual(lineDues([{ totalCents: 0 }, { totalCents: 500 }], 250), [0, 250]);
  assert.deepEqual(lineDues([{ totalCents: 0 }], 0), [0]);
  for (let run = 0; run < 2000; run++) {
    const lines = Array.from({ length: 1 + random(8) }, () => ({
      totalCents: random(5) === 0 ? -random(5000) : random(500000),
    }));
    const whole = lines.reduce((sum, line) => sum + line.totalCents, 0);
    if (whole <= 0) continue;
    const subtotal = random(whole + 1);
    const dues = lineDues(lines, subtotal);
    assert.equal(
      dues.reduce((sum, due) => sum + due, 0),
      subtotal,
      `run ${run}: shares add up`,
    );
    dues.forEach((due, index) => {
      assert.ok(Math.abs(due) <= Math.abs(lines[index].totalCents), `run ${run}: within the line`);
      assert.ok(due * lines[index].totalCents >= 0, `run ${run}: same sign as the line`);
    });
  }
});

const charge = (totalCents: number, status: string, paidCents = 0, releasedAt: Date | null = null) => ({
  totalCents,
  releasedAt,
  invoice: { id: `inv-${totalCents}-${status}`, number: 1, status, totalCents, paidCents, dueAt: null, issuedAt: null },
});
const job = (totalCents: number, rows: { value: number; charges?: ReturnType<typeof charge>[] }[], kind = 'PERCENT') =>
  ({
    id: 'job',
    totalCents,
    installments: rows.map((row, index) => ({
      id: `i${index + 1}`,
      position: index + 1,
      description: `Installment ${index + 1}`,
      kind,
      value: row.value,
      charges: row.charges ?? [],
    })),
  }) as unknown as ScheduleJob;

test('the view plans each installment and gives the last one still to invoice the remainder', () => {
  const view = scheduleView(job(10001, [{ value: 3333 }, { value: 3333 }, { value: 3334 }]));
  assert.deepEqual(
    view.installments.map((row) => row.plannedCents),
    [3333, 3333, 3335],
  );
  assert.deepEqual(
    view.installments.map((row) => row.state),
    ['NEXT', 'UPCOMING', 'UPCOMING'],
  );
  assert.equal(view.nextInstallmentId, 'i1');
  assert.deepEqual(view.problems, []);
  assert.deepEqual(view.progress, { paidCents: 0, awaitingCents: 0, draftCents: 0, remainingCents: 10001 });
});

test('invoiced installments count at what they billed, and a voided one is invoiced again', () => {
  // The job grew after the first two were invoiced; the second was then voided.
  const view = scheduleView(
    job(20000, [
      { value: 2500, charges: [charge(2500, 'PAID', 2500)] },
      { value: 2500, charges: [charge(2500, 'VOID', 0, new Date())] },
      { value: 5000, charges: [] },
    ]),
  );
  assert.deepEqual(
    view.installments.map((row) => [row.state, row.plannedCents, row.fixed]),
    [
      ['PAID', 2500, true],
      ['NEXT', 5000, true],
      ['UPCOMING', 12500, false],
    ],
  );
  assert.equal(view.invoicedCents, 2500);
  assert.equal(view.remainingCents, 17500);
  assert.deepEqual(view.progress, { paidCents: 2500, awaitingCents: 0, draftCents: 0, remainingCents: 17500 });
});

test('the progress bar separates paid, awaiting payment and draft amounts', () => {
  const view = scheduleView(
    job(10000, [
      { value: 3000, charges: [charge(3000, 'PARTIALLY_PAID', 1000)] },
      { value: 3000, charges: [charge(3000, 'DRAFT')] },
      { value: 4000 },
    ]),
  );
  assert.deepEqual(
    view.installments.map((row) => row.state),
    ['AWAITING_PAYMENT', 'DRAFT', 'NEXT'],
  );
  assert.deepEqual(view.progress, { paidCents: 1000, awaitingCents: 2000, draftCents: 3000, remainingCents: 4000 });
});

test('a job reduced below what is billed is reported', () => {
  const view = scheduleView(job(1000, [{ value: 5000, charges: [charge(1500, 'ISSUED')] }, { value: 5000 }]));
  assert.ok(view.problems.includes('The job total is below what its progress invoices already bill.'));
});

test("a quote schedule's amounts follow its total and the last installment takes the rest", () => {
  const percent = [
    { kind: 'PERCENT', value: 3333, position: 1 },
    { kind: 'PERCENT', value: 3333, position: 2 },
    { kind: 'PERCENT', value: 3334, position: 3 },
  ];
  assert.deepEqual(scheduleAmounts(percent, 10001), [3333, 3333, 3335]);
  const fixed = [
    { kind: 'FIXED', value: 40000, position: 1 },
    { kind: 'FIXED', value: 70000, position: 2 },
  ];
  assert.deepEqual(scheduleAmounts(fixed, 100000), [40000, 60000]);
  assert.equal(scheduleFits(fixed, 100000), true);
  assert.equal(scheduleFits(fixed, 40000), false, 'nothing left for the balance');
  assert.equal(scheduleFits([], 0), true, 'no schedule always fits');
  assert.equal(scheduleFits([fixed[1], fixed[0]], 100000), true, 'order comes from the positions');
  const view = quoteScheduleView({
    totalCents: 120000,
    scheduleDeposit: true,
    installments: [
      { position: 2, description: 'Final', kind: 'PERCENT', value: 7500 },
      { position: 1, description: 'Deposit', kind: 'PERCENT', value: 2500 },
    ],
  });
  assert.deepEqual(
    view.installments.map((row) => [row.position, row.amountCents, row.deposit, row.last]),
    [
      [1, 30000, true, false],
      [2, 90000, false, true],
    ],
  );
  assert.deepEqual([view.scheduled, view.kind, view.firstIsDeposit, view.problems], [true, 'PERCENT', true, []]);
  assert.deepEqual(
    quoteScheduleView({
      totalCents: 30000,
      scheduleDeposit: false,
      installments: fixed.map((row) => ({ ...row, description: 'x' })),
    }).problems,
    ['The installments add up to more than the quote total; adjust the payment schedule.'],
  );
  assert.deepEqual(
    quoteScheduleView({ totalCents: 500, scheduleDeposit: true, installments: [] }).firstIsDeposit,
    false,
  );
});
