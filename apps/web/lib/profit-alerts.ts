// How the account-wide alert reads on the web. Pure helpers; the API evaluates jobs.
export type ProfitAlertView = { thresholdBps: number; below: boolean; label: string | null };
export type ProfitAlertSetting = { thresholdBps: number | null; flaggedJobs: number };

/** "50%", "42.5%". */
export const alertPercent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/** A margin typed as a percentage ("50", "42.5", "12.25%") in basis points (1–10000), or null when it is not one. */
export function alertInputBps(text: string): number | null {
  const value = text.trim().replace(/%$/, '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const bps = Math.round(Number(value) * 100);
  return bps >= 1 && bps <= 10000 ? bps : null;
}

/** The report column's short form ("72.58% · 2.42pts below"); the full label is its accessible name. */
export const reportAlertText = (alert: { marginBps: number; thresholdBps: number }) =>
  `${alertPercent(alert.marginBps)} · ${Number(((alert.thresholdBps - alert.marginBps) / 100).toFixed(2))}pts below`;

/** The activity notice for an automatic profit alert, or null for any other activity. */
export function profitAlertActivity(item: { action: string; metadata?: unknown }) {
  if (item.action !== 'job.profit_alert') return null;
  const data = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as {
    jobNumber?: number;
    clientName?: string;
    marginBps?: number;
    thresholdBps?: number;
  };
  const parts = [
    data.jobNumber !== undefined ? `Job #${data.jobNumber}` : null,
    data.clientName ?? null,
    data.marginBps !== undefined && data.thresholdBps !== undefined
      ? `${alertPercent(data.marginBps)} against a ${alertPercent(data.thresholdBps)} alert`
      : null,
  ].filter(Boolean);
  return { title: 'A job dropped below your minimum profit threshold', detail: parts.join(' · ') };
}

/** The report rows to show: every job, or only those below the alert. */
export function alertRows<T extends { profitAlert?: unknown }>(jobs: T[], belowOnly: boolean) {
  return belowOnly ? jobs.filter((job) => job.profitAlert) : jobs;
}
