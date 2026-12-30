import type { User } from './api';
import type { Waypoint } from './timer-location';

export type TimeCategory = {
  id: string;
  code: string;
  name: string;
  payable: boolean;
  builtIn: boolean;
  active: boolean;
  version: number;
  /** Custom activities only. */
  description?: string | null;
  icon?: string | null;
};

export type TimeSettings = {
  weekStartsOn: number;
  displayFormat: 'HOURS_MINUTES' | 'DECIMAL';
  timeZone?: string;
  version: number;
  /** Whether people's own timers record where they start and stop (administrators choose; off by default). */
  recordTimerLocation?: boolean;
};

export type TimeEntry = {
  id: string;
  userId: string;
  user: Pick<User, 'id' | 'name'>;
  jobId: string | null;
  job: { id: string; number: number; title: string } | null;
  visitId: string | null;
  assessmentId: string | null;
  assessment: { id: string; request: { id: string; title: string } } | null;
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  payable: boolean;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  durationMinutes: number;
  elapsedSeconds: number;
  note: string | null;
  /** A break's length for its reminder; null for no reminder. */
  breakMinutes?: number | null;
  /** Where the timer started and stopped, when the company records it. */
  waypoints?: Waypoint[];
  source: 'MANUAL' | 'TIMER';
  status: 'UNAPPROVED' | 'APPROVED' | 'PAID';
  version: number;
  deletedAt: string | null;
  approvedAt: string | null;
  paidAt: string | null;
  isRunning: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canStop: boolean;
  costCents?: number;
  hourlyCostCents?: number;
};

export type TimeTotals = {
  totalSeconds: number;
  payableSeconds: number;
  unpaidSeconds: number;
  runningSeconds: number;
};

export type Timesheet = {
  serverNow: string;
  timeZone: string;
  from: string;
  to: string;
  days: string[];
  entries: TimeEntry[];
  totals: TimeTotals;
  settings: TimeSettings;
  users: (TimeTotals & { id: string; name: string; days: (TimeTotals & { date: string })[] })[];
};

export type TimerSnapshot = { serverNow: string; entry: TimeEntry | null };
export type TimeHistory = {
  items: {
    id: string;
    action: string;
    createdAt: string;
    actor: { id: string; name: string } | null;
    before: Partial<TimeEntry> | null;
    after: Partial<TimeEntry> | null;
  }[];
};
