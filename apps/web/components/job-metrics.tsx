'use client';

import { CalendarCheck, CalendarClock, LayoutList } from 'lucide-react';
import { money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { jobStatusFilters } from '@/lib/job-status';

type Metrics = {
  overview: Record<string, number>;
  recentVisits: { count: number; valueCents?: number };
  scheduledVisits: { count: number; valueCents?: number };
  windowDays: number;
};
const visits = (count: number) => `${count} ${count === 1 ? 'visit' : 'visits'}`;

/**
 * Key metrics: an overview of jobs by status (each opens that filter), recent visits (last 30 days) and
 * visits scheduled (next 30 days) with their value for people who see prices.
 */
export function JobKeyMetrics({
  refresh,
  filter,
  onFilter,
}: {
  refresh: number;
  filter: string;
  onFilter: (status: string) => void;
}) {
  const metrics = useResource<Metrics>('jobs/metrics', refresh);
  const data = metrics.data;
  if (metrics.error || !data) return null;
  const shown = jobStatusFilters.filter(([key]) => key in data.overview);
  return (
    <div className="job-metrics">
      <section className="card job-metric overview" aria-label="Jobs by status">
        <header>
          <LayoutList size={16} />
          <strong>Overview</strong>
        </header>
        <ul>
          {shown.map(([key, label]) => (
            <li key={key}>
              <button
                type="button"
                className={filter === key ? 'selected' : ''}
                aria-pressed={filter === key}
                onClick={() => onFilter(filter === key ? 'all' : key)}
              >
                <span>{label}</span>
                <b>{data.overview[key]}</b>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="card job-metric" aria-label={`Recent visits, last ${data.windowDays} days`}>
        <header>
          <CalendarCheck size={16} />
          <strong>Recent visits</strong>
          <small>Last {data.windowDays} days</small>
        </header>
        <b className="job-metric-value">
          {data.recentVisits.valueCents === undefined
            ? visits(data.recentVisits.count)
            : money(data.recentVisits.valueCents)}
        </b>
        {data.recentVisits.valueCents !== undefined && <small>{visits(data.recentVisits.count)}</small>}
      </section>
      <section className="card job-metric" aria-label={`Visits scheduled, next ${data.windowDays} days`}>
        <header>
          <CalendarClock size={16} />
          <strong>Visits scheduled</strong>
          <small>Next {data.windowDays} days</small>
        </header>
        <b className="job-metric-value">
          {data.scheduledVisits.valueCents === undefined
            ? visits(data.scheduledVisits.count)
            : money(data.scheduledVisits.valueCents)}
        </b>
        {data.scheduledVisits.valueCents !== undefined && <small>{visits(data.scheduledVisits.count)}</small>}
      </section>
    </div>
  );
}
