import assert from 'node:assert/strict';
import test from 'node:test';
import { batchInputSchema } from './batch-policy';
import { classifyClientInvoiceJob, type ClientJobFacts, type DueReminder } from './client-invoicing';

// Open Fieldwork's client-profile invoicing groups (Requires Invoicing, Action Required
// without reminders); late installments of payment schedules are listed display only (below).
const facts = (changes: Partial<ClientJobFacts> = {}): ClientJobFacts => ({
  id: 'job',
  status: 'ACTIVE',
  recurring: false,
  billingBasis: 'MANUAL',
  invoiced: false,
  openReminderCount: 0,
  dueReminders: [],
  upcomingVisitCount: 0,
  lateVisitCount: 0,
  completedUnbilledVisitCount: 0,
  ...changes,
});
const due = (changes: Partial<DueReminder> = {}): DueReminder => ({
  id: 'r1',
  version: 3,
  dueDate: '2026-10-15',
  coverage: 'JOB',
  periodStart: null,
  periodEnd: null,
  ...changes,
});
const period = (id: string, start: string, end: string) =>
  due({ id, coverage: 'PERIOD', periodStart: new Date(start), periodEnd: new Date(end) });

test('requires-invoicing and action-required groups follow their definitions', () => {
  assert.deepEqual(
    classifyClientInvoiceJob(facts({ dueReminders: [due()], openReminderCount: 1, upcomingVisitCount: 2 })),
    {
      category: 'REQUIRES_INVOICING',
      selection: { jobId: 'job', kind: 'ONE_OFF', reminders: [{ id: 'r1', version: 3 }] },
      unavailableReason: null,
    },
  );
  assert.deepEqual(classifyClientInvoiceJob(facts()), {
    category: 'ACTION_REQUIRED',
    selection: { jobId: 'job', kind: 'ONE_OFF' },
    unavailableReason: null,
  });
  // A closed job with a due reminder still requires invoicing; a closed job without one is not action-required.
  assert.equal(
    classifyClientInvoiceJob(facts({ status: 'COMPLETED', dueReminders: [due()], openReminderCount: 1 })).category,
    'REQUIRES_INVOICING',
  );
  assert.equal(classifyClientInvoiceJob(facts({ status: 'COMPLETED' })).category, null);
});

test('upcoming visits, future reminders, archived jobs and billed one-offs are not offered', () => {
  for (const changes of [
    { upcomingVisitCount: 1 },
    { openReminderCount: 1 },
    { status: 'ARCHIVED' },
    { invoiced: true },
  ])
    assert.deepEqual(classifyClientInvoiceJob(facts(changes)), {
      category: null,
      selection: null,
      unavailableReason: null,
    });
  // Late visits do not count as upcoming, as they have their own Late status.
  assert.equal(classifyClientInvoiceJob(facts({ lateVisitCount: 2 })).category, 'ACTION_REQUIRED');
  const billed = classifyClientInvoiceJob(facts({ invoiced: true, dueReminders: [due()], openReminderCount: 1 }));
  assert.equal(billed.category, 'REQUIRES_INVOICING');
  assert.equal(billed.selection, null);
  assert.match(billed.unavailableReason!, /already invoiced/);
  assert.equal(
    classifyClientInvoiceJob(facts({ dueReminders: [due({ coverage: 'VISIT' })], openReminderCount: 1 })).selection,
    null,
  );
});

test('recurring selections reuse batch kinds and never invent fixed periods', () => {
  const perVisit = facts({ recurring: true, billingBasis: 'PER_VISIT', completedUnbilledVisitCount: 2 });
  assert.deepEqual(classifyClientInvoiceJob(perVisit).selection, { jobId: 'job', kind: 'PER_VISIT' });
  assert.equal(classifyClientInvoiceJob({ ...perVisit, completedUnbilledVisitCount: 0 }).category, null);
  assert.deepEqual(
    classifyClientInvoiceJob({ ...perVisit, completedUnbilledVisitCount: 0, lateVisitCount: 1 }).selection,
    { jobId: 'job', kind: 'PER_VISIT' },
  );
  const fixed = facts({
    recurring: true,
    billingBasis: 'FIXED_PERIOD',
    openReminderCount: 3,
    dueReminders: [
      period('b', '2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z'),
      period('a', '2026-08-01T00:00:00Z', '2026-09-01T00:00:00Z'),
      period('c', '2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z'),
    ],
  });
  assert.deepEqual(classifyClientInvoiceJob(fixed).selection, {
    jobId: 'job',
    kind: 'FIXED_PERIOD',
    periods: [
      {
        periodStart: '2026-08-01T00:00:00.000Z',
        periodEnd: '2026-09-01T00:00:00.000Z',
        reminders: [{ id: 'a', version: 3 }],
      },
      {
        periodStart: '2026-09-01T00:00:00.000Z',
        periodEnd: '2026-10-01T00:00:00.000Z',
        reminders: [
          { id: 'b', version: 3 },
          { id: 'c', version: 3 },
        ],
      },
    ],
  });
  const noPeriods = classifyClientInvoiceJob(facts({ recurring: true, billingBasis: 'FIXED_PERIOD' }));
  assert.equal(noPeriods.category, 'ACTION_REQUIRED');
  assert.equal(noPeriods.selection, null);
  assert.match(noPeriods.unavailableReason!, /invoicing plan/);
  assert.equal(
    classifyClientInvoiceJob(
      facts({ recurring: true, billingBasis: 'FIXED_PERIOD', openReminderCount: 1, dueReminders: [due()] }),
    ).selection,
    null,
  );
  assert.match(
    classifyClientInvoiceJob(facts({ recurring: true, billingBasis: 'MANUAL' })).unavailableReason!,
    /recurring billing/,
  );
});

test('client invoicing mode requires its client and keeps fixed periods reminder-backed', () => {
  const one = { jobId: 'cjob1', kind: 'ONE_OFF' };
  assert.equal(
    batchInputSchema.safeParse({ selectionMode: 'CLIENT_JOBS', clientId: 'cclient1', selections: [one] }).success,
    true,
  );
  assert.equal(batchInputSchema.safeParse({ selectionMode: 'CLIENT_JOBS', selections: [one] }).success, false);
  assert.equal(
    batchInputSchema.safeParse({ selectionMode: 'EXPLICIT_JOBS', clientId: 'cclient1', selections: [one] }).success,
    false,
  );
  const fixed = {
    jobId: 'cjob1',
    kind: 'FIXED_PERIOD',
    periods: [{ periodStart: '2026-08-01T00:00:00Z', periodEnd: '2026-09-01T00:00:00Z' }],
  };
  assert.equal(
    batchInputSchema.safeParse({ selectionMode: 'CLIENT_JOBS', clientId: 'cclient1', selections: [fixed] }).success,
    false,
  );
  assert.equal(batchInputSchema.safeParse({ selectionMode: 'EXPLICIT_JOBS', selections: [fixed] }).success, true);
});

// A scheduled job whose installment invoice is past
// due is listed as Late payment, display only: installments are never combined.
test('a scheduled job with a past-due installment invoice is listed as late payment, never selectable', () => {
  const late = classifyClientInvoiceJob(
    facts({ status: 'ACTIVE', scheduled: true, upcomingVisitCount: 1, latePaymentInvoices: [41, 43] }),
  );
  assert.equal(late.category, 'LATE_PAYMENT');
  assert.equal(late.selection, null);
  assert.match(late.unavailableReason ?? '', /Installment invoice #41, #43 is past due/);
  assert.deepEqual(
    classifyClientInvoiceJob(facts({ scheduled: true, upcomingVisitCount: 1 })),
    { category: null, selection: null, unavailableReason: null },
    'on schedule: not listed',
  );
  const both = classifyClientInvoiceJob(facts({ scheduled: true, latePaymentInvoices: [41] }));
  assert.deepEqual(
    [both.category, both.selection],
    ['ACTION_REQUIRED', null],
    'action required stays the group; the reason names the late invoice',
  );
  assert.match(both.unavailableReason ?? '', /#41 is past due/);
  assert.equal(
    classifyClientInvoiceJob(
      facts({
        recurring: true,
        billingBasis: 'PER_VISIT',
        scheduled: true,
        upcomingVisitCount: 1,
        latePaymentInvoices: [41],
      }),
    ).category,
    null,
    'only one-off jobs have payment schedules',
  );
});
