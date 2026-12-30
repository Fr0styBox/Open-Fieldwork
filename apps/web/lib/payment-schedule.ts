// How a job's payment schedule reads and is edited. Pure helpers; the API decides.
export type InstallmentKind = 'PERCENT' | 'FIXED';
export type InstallmentState = 'NEXT' | 'UPCOMING' | 'DRAFT' | 'AWAITING_PAYMENT' | 'PAID' | 'CLOSED';
export type ScheduleInvoice = {
  id: string;
  number: number;
  status: string;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  dueAt: string | null;
  issuedAt: string | null;
};
export type ScheduleRow = {
  id: string;
  position: number;
  description: string;
  kind: InstallmentKind;
  value: number;
  plannedCents: number;
  state: InstallmentState;
  last: boolean;
  fixed: boolean;
  invoice: ScheduleInvoice | null;
};
export type PaymentSchedule = {
  jobId: string;
  scheduled: boolean;
  kind: InstallmentKind | null;
  jobTotalCents: number;
  invoicedCents: number;
  remainingCents: number;
  progress: { paidCents: number; awaitingCents: number; draftCents: number; remainingCents: number };
  installments: ScheduleRow[];
  nextInstallmentId: string | null;
  problems: string[];
};
/** What an invoice shows of its job's schedule (staff detail, PDF and client hub). */
export type ProgressSummary = {
  position: number;
  count: number;
  description: string;
  jobNumber: number;
  jobTotalCents: number;
  schedule: {
    position: number;
    description: string;
    percentBps: number | null;
    totalCents: number;
    status: 'PAID' | 'AWAITING_PAYMENT' | 'UPCOMING' | 'CLOSED';
    current: boolean;
  }[];
};
/** A row in the schedule editor. `amount` is what was typed: a percentage, or a currency amount. */
export type DraftRow = {
  key: string;
  id?: string;
  description: string;
  amount: string;
  locked: boolean;
  fixed: boolean;
  billedCents?: number;
};

export const maxInstallments = 20;
export const stateLabels: Record<InstallmentState, string> = {
  NEXT: 'Ready to invoice',
  UPCOMING: 'Upcoming',
  DRAFT: 'Draft invoice',
  AWAITING_PAYMENT: 'Awaiting payment',
  PAID: 'Paid',
  CLOSED: 'Closed',
};
export const clientStatusLabels: Record<ProgressSummary['schedule'][number]['status'], string> = {
  PAID: 'Paid',
  AWAITING_PAYMENT: 'Awaiting payment',
  UPCOMING: 'Upcoming',
  CLOSED: 'Closed',
};

/** "25%", "33.33%". */
export const percentText = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
/** The same half-up rounding the API uses for a percentage of the job total. */
export const percentOf = (totalCents: number, bps: number) => Math.floor((totalCents * bps * 2 + 10000) / 20000);

/** A typed percentage (to 0.01%) as basis points, or a typed amount as cents; null when it is not a positive number. */
export function parseValue(kind: InstallmentKind, text: string): number | null {
  const clean = text.replace(/[,\s%$]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, fraction = ''] = clean.split('.');
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return kind === 'PERCENT' && value >= 10000 ? null : value;
}

/** How a stored value reads in the editor. */
export const valueText = (kind: InstallmentKind, value: number) =>
  kind === 'PERCENT' ? String(Number((value / 100).toFixed(2))) : (value / 100).toFixed(2);

let counter = 0;
const key = () => `row-${++counter}`;

/** The editor's starting rows: the saved schedule, or a deposit and a final payment. */
export function draftRows(schedule: PaymentSchedule | null): { kind: InstallmentKind; rows: DraftRow[] } {
  if (!schedule?.installments.length)
    return {
      kind: 'PERCENT',
      rows: [
        { key: key(), description: 'Deposit', amount: '50', locked: false, fixed: false },
        { key: key(), description: 'Final payment', amount: '50', locked: false, fixed: false },
      ],
    };
  const kind = schedule.kind ?? 'PERCENT';
  return {
    kind,
    rows: schedule.installments.map((row) => ({
      key: key(),
      id: row.id,
      description: row.description,
      amount: valueText(kind, row.value),
      locked: !!row.invoice,
      fixed: row.fixed,
      ...(row.invoice ? { billedCents: row.plannedCents } : {}),
    })),
  };
}

export const blankRow = (): DraftRow => ({ key: key(), description: '', amount: '', locked: false, fixed: false });

/** A row can be removed unless it has (or had) an invoice, or a row after it does: those keep their places. */
export const removable = (rows: DraftRow[], index: number) =>
  !rows[index].fixed && !rows.slice(index + 1).some((row) => row.fixed) && rows.length > 2;

/**
 * Live feedback while editing: each row's amount (invoiced rows at what they billed; the last row still to invoice
 * takes what is left), the sum against the target (100% or the job total) and the first problem, if any.
 */
export function draftSummary(
  kind: InstallmentKind,
  rows: DraftRow[],
  jobTotalCents: number,
  noun: 'job' | 'quote' = 'job',
) {
  const values = rows.map((row) => parseValue(kind, row.amount));
  const finalIndex = rows.map((row) => !row.locked).lastIndexOf(true);
  const billed = rows.reduce((sum, row) => sum + (row.locked ? (row.billedCents ?? 0) : 0), 0);
  const planned = rows.map((row, index) =>
    row.locked
      ? (row.billedCents ?? 0)
      : index === finalIndex || values[index] === null
        ? null
        : kind === 'PERCENT'
          ? percentOf(jobTotalCents, values[index]!)
          : values[index]!,
  );
  const others = planned.reduce<number>(
    (sum, cents, index) => sum + (!rows[index].locked && index !== finalIndex ? (cents ?? 0) : 0),
    0,
  );
  const amounts = planned.map((cents, index) =>
    index === finalIndex && values[index] !== null
      ? kind === 'PERCENT'
        ? jobTotalCents - billed - others
        : values[index]
      : cents,
  );
  // A fixed schedule counts invoiced rows at what they billed.
  const sum = rows.reduce(
    (total, row, index) => total + (kind === 'FIXED' && row.locked ? (row.billedCents ?? 0) : (values[index] ?? 0)),
    0,
  );
  const target = kind === 'PERCENT' ? 10000 : jobTotalCents;
  const problems: string[] = [];
  if (rows.length < 2) problems.push('Add at least two installments.');
  if (rows.length > maxInstallments) problems.push(`Use at most ${maxInstallments} installments.`);
  if (rows.some((row) => !row.description.trim())) problems.push('Describe each installment.');
  if (rows.some((row) => row.description.trim().length > 200))
    problems.push('Keep each description to 200 characters.');
  if (values.some((value) => value === null))
    problems.push(
      kind === 'PERCENT'
        ? 'Enter each installment as a percentage above 0 and below 100.'
        : 'Enter each installment as an amount above zero.',
    );
  else if (sum !== target)
    problems.push(
      kind === 'PERCENT'
        ? `The percentages add up to ${percentText(sum)}, not 100%.`
        : `The installments must add up to the ${noun} total.`,
    );
  if (jobTotalCents < rows.length)
    problems.push(`The ${noun} total is too small to split into this many installments.`);
  if (!problems.length && amounts.some((cents, index) => !rows[index].locked && (cents ?? 0) <= 0))
    problems.push('Every installment still to invoice needs an amount above zero.');
  return { values, amounts, sum, target, difference: target - sum, problems };
}

/** The request body for saving the schedule. */
export function schedulePayload(kind: InstallmentKind, rows: DraftRow[]) {
  return {
    kind,
    installments: rows.map((row) => ({
      ...(row.id ? { id: row.id } : {}),
      description: row.description.trim(),
      value: parseValue(kind, row.amount) ?? 0,
    })),
  };
}

/** Widths (0–100) of the progress bar's paid, awaiting payment and draft segments; the rest is still to invoice. */
export function progressSegments(schedule: Pick<PaymentSchedule, 'jobTotalCents' | 'progress'>) {
  const whole = Math.max(
    1,
    schedule.jobTotalCents,
    schedule.progress.paidCents +
      schedule.progress.awaitingCents +
      schedule.progress.draftCents +
      schedule.progress.remainingCents,
  );
  const width = (cents: number) => Math.max(0, Math.min(100, Math.round((cents / whole) * 1000) / 10));
  return {
    paid: width(schedule.progress.paidCents),
    awaiting: width(schedule.progress.awaitingCents),
    draft: width(schedule.progress.draftCents),
  };
}

/** "Installment 2 of 3 · Progress payment". */
export const installmentTitle = (summary: Pick<ProgressSummary, 'position' | 'count' | 'description'>) =>
  `Installment ${summary.position} of ${summary.count} · ${summary.description}`;

/** A quote's payment schedule, as amounts of the quote's current total. */
export type QuoteScheduleRow = {
  position: number;
  description: string;
  kind: InstallmentKind;
  value: number;
  amountCents: number;
  deposit: boolean;
  last: boolean;
};
export type QuoteSchedule = {
  scheduled: boolean;
  kind: InstallmentKind | null;
  firstIsDeposit: boolean;
  quoteTotalCents: number;
  installments: QuoteScheduleRow[];
  problems: string[];
};

/** The quote editor starts from the saved schedule, or a deposit and a final payment. */
export function quoteDraftRows(schedule: QuoteSchedule | null): { kind: InstallmentKind; rows: DraftRow[] } {
  if (!schedule?.installments.length) return draftRows(null);
  const kind = schedule.kind ?? 'PERCENT';
  return {
    kind,
    rows: schedule.installments.map((row) => ({
      key: key(),
      description: row.description,
      amount: valueText(kind, row.value),
      locked: false,
      fixed: false,
    })),
  };
}

/** "25%" for a percentage, "Fixed" for an amount. */
export const shareText = (row: { kind: InstallmentKind; value: number }) =>
  row.kind === 'PERCENT' ? percentText(row.value) : 'Fixed';
