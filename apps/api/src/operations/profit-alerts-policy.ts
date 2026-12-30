/**
 * An account-wide minimum margin. One-off jobs with a price whose margin falls below it are flagged; a flag is raised
 * once per drop, so a job that stays below is not announced again, and a job that recovers and drops again is.
 */
export const DIGEST_HOUR = 8;
/** Jobs listed in one digest email; the rest are counted. */
export const DIGEST_LIMIT = 50;
/** A margin far below zero (a tiny price against large costs) is stored at this floor. */
export const MARGIN_FLOOR_BPS = -2_000_000_000;

/** Whether a margin is below the alert (none without a price or an alert). */
export const belowAlert = (marginBps: number | null, thresholdBps: number | null) =>
  marginBps !== null && thresholdBps !== null && marginBps < thresholdBps;

const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
/** "42% – 8pts below your 50% alert". */
export function alertLabel(marginBps: number, thresholdBps: number) {
  const points = Number(((thresholdBps - marginBps) / 100).toFixed(2));
  return `${percent(Math.max(marginBps, MARGIN_FLOOR_BPS))} – ${points}pts below your ${percent(thresholdBps)} alert`;
}
export const alertPercent = percent;

/** What the job page shows for one-off jobs while an alert is set. */
export function profitAlertView(recurring: boolean, marginBps: number | null, thresholdBps: number | null) {
  if (recurring || thresholdBps === null) return null;
  const below = belowAlert(marginBps, thresholdBps);
  return { thresholdBps, below, label: below ? alertLabel(marginBps!, thresholdBps) : null };
}

/**
 * The flag changes an evaluation makes: jobs newly below are raised; jobs still below keep their flag (no new notice)
 * with their current margin; jobs no longer below, no longer qualifying or no longer evaluated are cleared.
 */
export function flagChanges(
  evaluated: { jobId: string; marginBps: number | null }[],
  flagged: Set<string>,
  thresholdBps: number | null,
  complete: boolean,
) {
  const raise: { jobId: string; marginBps: number }[] = [],
    keep: { jobId: string; marginBps: number }[] = [],
    clear: string[] = [];
  const seen = new Set<string>();
  for (const job of evaluated) {
    seen.add(job.jobId);
    const below = belowAlert(job.marginBps, thresholdBps);
    const marginBps = below ? Math.max(job.marginBps!, MARGIN_FLOOR_BPS) : 0;
    if (below) (flagged.has(job.jobId) ? keep : raise).push({ jobId: job.jobId, marginBps });
    else if (flagged.has(job.jobId)) clear.push(job.jobId);
  }
  // A full evaluation also clears flags on jobs it no longer covers (for example, a job that became recurring).
  if (complete) for (const jobId of flagged) if (!seen.has(jobId)) clear.push(jobId);
  return { raise, keep, clear };
}

/** The daily digest goes out once per local day, from 08:00, while the alert is on. */
export const digestDue = (
  localDate: string,
  localHour: number,
  sentOn: string | null,
  thresholdBps: number | null,
  hour = DIGEST_HOUR,
) => thresholdBps !== null && localHour >= hour && sentOn !== localDate;

/** The digest text: each job newly below since the last digest, still flagged at delivery. */
export function digestText(input: {
  companyName: string;
  thresholdBps: number;
  date: string;
  webOrigin: string;
  jobs: { id: string; number: number; title: string; clientName: string; marginBps: number }[];
  recovered: number;
}) {
  const shown = input.jobs.slice(0, DIGEST_LIMIT);
  const lines = shown.map(
    (job) =>
      `Job #${job.number} – ${job.title} (${job.clientName}): ${alertLabel(job.marginBps, input.thresholdBps)}\n${input.webOrigin}/jobs/${job.id}`,
  );
  const more = input.jobs.length - shown.length;
  const count = input.jobs.length;
  return {
    subject: `${count} job${count === 1 ? '' : 's'} dropped below your ${percent(input.thresholdBps)} profit alert`,
    text: [
      `${count === 1 ? 'A job' : `${count} jobs`} at ${input.companyName} dropped below your minimum profit threshold of ${percent(input.thresholdBps)} (daily summary for ${input.date}).`,
      '',
      ...lines,
      ...(more > 0 ? [`…and ${more} more. See the job profitability report.`] : []),
      ...(input.recovered > 0
        ? ['', `${input.recovered} other job${input.recovered === 1 ? ' has' : 's have'} since recovered.`]
        : []),
      '',
      'Costs and profit are internal and are never shown to clients. Turn the alert off in job costing to stop this summary.',
    ].join('\n'),
  };
}
