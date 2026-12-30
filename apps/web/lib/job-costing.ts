// How the job's profit bar reads. Pure helpers; the API calculates.
import type { ProfitAlertView } from './profit-alerts';

export type JobCosting = {
  window: 'ALL_TIME' | 'LAST_30_DAYS';
  fromDate: string | null;
  toDate: string | null;
  revenueCents: number;
  lineItemCostCents: number;
  laborCostCents: number;
  expenseCents: number;
  totalCostCents: number;
  profitCents: number;
  marginBps: number | null;
  complete: boolean;
  runningTimers: number;
  visits?: number;
  invoiceReminders?: number;
  /** one-off jobs while a profit alert is set; null otherwise. */
  profitAlert?: ProfitAlertView | null;
};

/** "39.1%", "-200%". */
export const marginText = (bps: number) => `${Number((bps / 100).toFixed(1))}%`;

/** Widths (0–100) of the bar's line item cost, labor, expense and profit segments, on the larger of price or costs. */
export function costingSegments(
  costing: Pick<JobCosting, 'revenueCents' | 'lineItemCostCents' | 'laborCostCents' | 'expenseCents' | 'profitCents'>,
) {
  const parts = [
    costing.lineItemCostCents,
    costing.laborCostCents,
    Math.max(0, costing.expenseCents),
    Math.max(0, costing.profitCents),
  ];
  const whole = Math.max(
    1,
    costing.revenueCents,
    parts.reduce((sum, part) => sum + part, 0),
  );
  const width = (cents: number) => Math.round((Math.max(0, cents) / whole) * 1000) / 10;
  return { lineItems: width(parts[0]), labor: width(parts[1]), expenses: width(parts[2]), profit: width(parts[3]) };
}

/** A finished job shows its margin; one in progress shows costs so far. */
export function headline(costing: Pick<JobCosting, 'complete' | 'marginBps'>) {
  if (costing.complete && costing.marginBps !== null)
    return { label: 'Profit margin', value: marginText(costing.marginBps) };
  return { label: 'Costs so far', value: null };
}

/** What the figures cover. */
export function windowNote(costing: Pick<JobCosting, 'window' | 'visits' | 'invoiceReminders'>, range: string) {
  if (costing.window === 'ALL_TIME') return 'The whole job.';
  const counts = [
    costing.visits !== undefined ? `${costing.visits} ${costing.visits === 1 ? 'visit' : 'visits'}` : null,
    costing.invoiceReminders !== undefined
      ? `${costing.invoiceReminders} invoice ${costing.invoiceReminders === 1 ? 'reminder' : 'reminders'}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return `The last 30 days, including today (${range})${counts ? ` · ${counts}` : ''}.`;
}
