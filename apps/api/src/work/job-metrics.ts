import { addDays, localDate } from '../time/time-policy';

/**
 * Job metrics: an overview by status, and the visits of the last and next 30 days with their values. Pure rules; the
 * API loads the visits.
 *
 * A visit's value: a job billed per visit uses the visit's own priced lines (captured when it was scheduled); any
 * other job spreads its line total evenly across its visits that are not cancelled, so a job's visits add up to its
 * total once. Values are before tax and discounts, like the lines they come from.
 */
export const METRIC_WINDOW_DAYS = 30;
export type MetricVisit = { id: string; jobId: string; status: string; startAt: Date | null; lineCents: number };
export type MetricJob = { id: string; billingBasis: string | null; subtotalCents: number };

/** Each counted visit's value in cents, by visit id. */
export function visitValues(visits: MetricVisit[], jobs: MetricJob[]) {
  const values = new Map<string, number>();
  const byJob = new Map<string, MetricVisit[]>();
  for (const visit of visits)
    if (visit.status !== 'CANCELLED') byJob.set(visit.jobId, [...(byJob.get(visit.jobId) ?? []), visit]);
  for (const job of jobs) {
    const own = (byJob.get(job.id) ?? []).sort(
      (a, b) => (a.startAt?.getTime() ?? Infinity) - (b.startAt?.getTime() ?? Infinity) || a.id.localeCompare(b.id),
    );
    if (!own.length) continue;
    if (job.billingBasis === 'PER_VISIT') {
      for (const visit of own) values.set(visit.id, visit.lineCents);
      continue;
    }
    // Even shares; the first visits take the leftover cents so the shares add up exactly.
    const base = Math.floor(job.subtotalCents / own.length),
      extra = job.subtotalCents - base * own.length;
    own.forEach((visit, index) => values.set(visit.id, base + (index < extra ? 1 : 0)));
  }
  return values;
}

/**
 * Recent visits are dated in the 30 days before today and were not cancelled; scheduled visits are open (scheduled or
 * in progress) and dated from today through the next 29 days, in the company's time zone.
 */
export function visitMetrics(visits: MetricVisit[], jobs: MetricJob[], now: Date, timeZone: string) {
  const values = visitValues(visits, jobs);
  const today = localDate(now, timeZone),
    from = addDays(today, -METRIC_WINDOW_DAYS),
    until = addDays(today, METRIC_WINDOW_DAYS);
  const recent = { count: 0, valueCents: 0 },
    scheduled = { count: 0, valueCents: 0 };
  for (const visit of visits) {
    if (!visit.startAt || visit.status === 'CANCELLED') continue;
    const day = localDate(visit.startAt, timeZone),
      value = values.get(visit.id) ?? 0;
    if (day >= from && day < today) {
      recent.count++;
      recent.valueCents += value;
    }
    if (day >= today && day < until && (visit.status === 'SCHEDULED' || visit.status === 'IN_PROGRESS')) {
      scheduled.count++;
      scheduled.valueCents += value;
    }
  }
  return { recentVisits: recent, scheduledVisits: scheduled };
}
