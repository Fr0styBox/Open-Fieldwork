// How the board, brief and outcomes read on the web. Pure helpers; the API derives stages.
import type { Permissions } from './permissions';
import type { StageKey } from './pipeline-moves';

export type Person = { id: string; name: string };
export type PipelineCard = {
  kind: 'request' | 'quote';
  id: string;
  number: number | null;
  title: string;
  client: Person;
  salesperson: Person | null;
  valueCents: number | null;
  createdAt: string;
  stageSince: string;
  freshness: 'NEW' | 'STALE' | null;
  canMarkLost: boolean;
  task: { id: string; title: string; dueOn: string | null; overdue: boolean } | null;
  openTasks: number;
  /** The card's stage, its request's assessment, and whether an online booking awaits approval. */
  stage: StageKey;
  assessmentId: string | null;
  approvalPending: boolean;
  /** The column it shows in (a custom stage id, or its built-in stage). */
  column: string;
};
/** A board column: a built-in stage, or a custom stage after one (`key` is then the custom stage id). */
export type PipelineStage = {
  key: string;
  label: string;
  custom: boolean;
  section: 'REQUEST' | 'QUOTE';
  afterStage: StageKey | null;
  count: number;
  valueCents: number;
  items: PipelineCard[];
};
/** A task on the schedule, with the opportunity it belongs to. */
export type ScheduleTask = OpportunityTask & {
  opportunity: { kind: 'request' | 'quote'; id: string; number: number | null; title: string; client: Person };
};
export type Totals = { count: number; valueCents: number };
export type PipelineBoard = {
  stages: PipelineStage[];
  won30: Totals;
  lost30: Totals;
  salespeople: Person[];
  total: number;
};
export type OpportunityTask = {
  id: string;
  title: string;
  instructions: string | null;
  dueOn: string | null;
  completedAt: string | null;
  createdAt: string;
  owner: Person | null;
};
export type OpportunityBrief = {
  kind: 'request' | 'quote';
  id: string;
  number: number | null;
  title: string;
  description: string | null;
  status: string;
  stage: string | null;
  canMarkLost: boolean;
  valueCents: number | null;
  createdAt: string;
  stageSince: string | null;
  client: Person & { email: string | null; phone: string | null };
  property: { name: string; address: string } | null;
  salesperson: Person | null;
  tasks: OpportunityTask[];
  requestId?: string | null;
  changeRequest?: string | null;
  sentAt?: string | null;
  /** The custom stage it shows in, while it is still in the built-in stage it was placed from. */
  customStage: { id: string; name: string; since: string } | null;
};
export type Outcome = {
  outcome: 'WON' | 'LOST';
  kind: 'request' | 'quote';
  id: string;
  number: number | null;
  title: string;
  client: Person;
  createdAt: string;
  closedAt: string;
  totalCents: number;
  lostReason: string | null;
};
export type OutcomeReport = { items: Outcome[]; won: Totals; lost: Totals };
export type BoardFilters = {
  salespersonId: string;
  preset: DatePreset;
  from: string;
  to: string;
  sort: 'time_in_stage' | 'created' | 'value';
  search: string;
};

/** Suggested lost reasons; any other reason can be typed. */
export const lostReasons = ['Price', 'Chose a competitor', 'No response', 'Timing', 'Not a good fit'];
export const sortLabels: [BoardFilters['sort'], string][] = [
  ['time_in_stage', 'Time in stage'],
  ['created', 'Created date'],
  ['value', 'Value'],
];
export const datePresets = [
  ['all', 'All dates'],
  ['last_week', 'Last week'],
  ['last_30_days', 'Last 30 days'],
  ['last_month', 'Last month'],
  ['this_month', 'This month'],
  ['this_year', 'This year'],
  ['last_12_months', 'Last 12 months'],
  ['custom', 'Custom range'],
] as const;
export type DatePreset = (typeof datePresets)[number][0];

/** Access: administrators, or office users who edit everyone's schedule, requests and quotes and have pricing and reports. */
export function canUsePipeline(user: { role: string; permissions?: Permissions | null } | null | undefined) {
  if (!user || user.role === 'FIELD') return false;
  if (user.role === 'ADMIN') return true;
  const p = user.permissions;
  const edits = (level?: string) => level === 'EDIT' || level === 'DELETE';
  return (
    !!p &&
    edits(p.requests) &&
    edits(p.quotes) &&
    (p.schedule === 'EDIT_ALL' || p.schedule === 'DELETE_ALL') &&
    p.showPricing &&
    p.reports
  );
}

const shift = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const monthStart = (date: string, months = 0) => {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
};
/** The company-local dates a preset covers (weeks start on Monday unless told otherwise). */
export function presetRange(preset: DatePreset, today: string, weekStartsOn = 1): { from?: string; to?: string } {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const thisWeek = shift(today, -((weekday - weekStartsOn + 7) % 7));
  switch (preset) {
    case 'last_week':
      return { from: shift(thisWeek, -7), to: shift(thisWeek, -1) };
    case 'last_30_days':
      return { from: shift(today, -29), to: today };
    case 'last_month':
      return { from: monthStart(today, -1), to: shift(monthStart(today), -1) };
    case 'this_month':
      return { from: monthStart(today), to: today };
    case 'this_year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'last_12_months': {
      const start = new Date(`${today}T00:00:00Z`);
      start.setUTCFullYear(start.getUTCFullYear() - 1);
      return { from: shift(start.toISOString().slice(0, 10), 1), to: today };
    }
    default:
      return {};
  }
}

/** The board's query string from its filters. */
export function boardQuery(filters: BoardFilters, today: string) {
  const range =
    filters.preset === 'custom'
      ? { from: filters.from || undefined, to: filters.to || undefined }
      : presetRange(filters.preset, today);
  const query = new URLSearchParams();
  if (filters.salespersonId) query.set('salespersonId', filters.salespersonId);
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  if (filters.sort !== 'time_in_stage') query.set('sort', filters.sort);
  if (filters.search.trim()) query.set('search', filters.search.trim());
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** "Under an hour", "5 hours", "3 days" in the stage. */
export function timeInStage(since: string, now: Date) {
  const hours = Math.max(0, (now.getTime() - new Date(since).getTime()) / 3_600_000);
  if (hours < 1) return 'Under an hour';
  if (hours < 24) return `${Math.floor(hours)} ${Math.floor(hours) === 1 ? 'hour' : 'hours'}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

export const recordHref = (item: { kind: 'request' | 'quote'; id: string }) =>
  item.kind === 'request' ? `/requests/${item.id}` : `/quotes/${item.id}`;
export const cardLabel = (item: { kind: 'request' | 'quote'; number: number | null }) =>
  item.kind === 'request' ? 'Request' : `Quote #${item.number}`;

/**
 * Dropping a card on a custom stage places it there, and on its own built-in stage takes it back out; other built-in
 * stages use the stage moves (pipeline-moves). Null when the drop is not a placement.
 */
export function placementFor(
  card: { stage: string; column: string },
  target: { key: string; custom: boolean },
): { stageId: string | null } | null {
  if (target.key === card.column) return null;
  if (target.custom) return { stageId: target.key };
  return target.key === card.stage && card.column !== card.stage ? { stageId: null } : null;
}
/**
 * Where Up or Down puts a custom stage: past its neighbour in the same place, or across the next built-in stage of
 * its section. Not before a section's first stage, nor past its end.
 */
export function stageStep(
  columns: Pick<PipelineStage, 'key' | 'custom' | 'section' | 'afterStage'>[],
  stageId: string,
  direction: -1 | 1,
): { afterStage: string; position: number } | null {
  const index = columns.findIndex((column) => column.key === stageId),
    stage = columns[index];
  if (!stage?.custom) return null;
  const neighbour = columns[index + direction];
  if (!neighbour || neighbour.section !== stage.section) return null;
  const groupOf = (afterStage: string) => columns.filter((column) => column.custom && column.afterStage === afterStage);
  const position = groupOf(stage.afterStage!).findIndex((column) => column.key === stageId);
  if (neighbour.custom) return { afterStage: stage.afterStage!, position: position + direction };
  if (direction === 1) return { afterStage: neighbour.key, position: 0 };
  // Up across a built-in stage: to the end of the place before it (the section's first stage cannot be passed).
  const before = columns
    .slice(0, columns.indexOf(neighbour))
    .reverse()
    .find((column) => !column.custom);
  if (!before || before.section !== stage.section) return null;
  return { afterStage: before.key, position: groupOf(before.key).length };
}
