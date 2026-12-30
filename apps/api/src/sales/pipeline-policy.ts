import type { RequestDisplayStatus } from '../crm/request-status';

/**
 * Opportunities from requests and quotes, their stages, freshness, card task and order. Contract:
 * docs/features/sales-pipeline.md.
 */
export const pipelineStages = [
  ['NEW_REQUEST', 'New request'],
  ['ASSESSMENT_UNSCHEDULED', 'Assessment unscheduled'],
  ['ASSESSMENT_SCHEDULED', 'Assessment scheduled'],
  ['ASSESSMENT_COMPLETED', 'Assessment completed'],
  ['DRAFT_QUOTE', 'Draft quote'],
  ['AWAITING_RESPONSE', 'Awaiting response'],
  ['CHANGES_REQUESTED', 'Changes requested'],
] as const;
export type PipelineStage = (typeof pipelineStages)[number][0];
export const MAX_OPEN_TASKS = 5;
export const MAX_COMPLETED_TASKS = 5;
const HOUR = 3_600_000;

/** A request's stage from its status; converted and archived requests are not on the board. */
export function requestStage(status: RequestDisplayStatus): PipelineStage | null {
  switch (status) {
    // A booking awaiting approval sits in the New column.
    case 'NEW':
    case 'NEEDS_APPROVAL':
      return 'NEW_REQUEST';
    case 'UNSCHEDULED':
      return 'ASSESSMENT_UNSCHEDULED';
    case 'TODAY':
    case 'UPCOMING':
    case 'OVERDUE':
      return 'ASSESSMENT_SCHEDULED';
    case 'ASSESSMENT_COMPLETED':
      return 'ASSESSMENT_COMPLETED';
    default:
      return null;
  }
}
/** A quote's stage from its status; approved, converted and archived quotes are closed. */
export function quoteStage(status: string): PipelineStage | null {
  return status === 'DRAFT'
    ? 'DRAFT_QUOTE'
    : status === 'AWAITING_RESPONSE'
      ? 'AWAITING_RESPONSE'
      : status === 'CHANGES_REQUESTED'
        ? 'CHANGES_REQUESTED'
        : null;
}
/** Mark as Lost works from every stage but Draft quote. */
export const canMarkLost = (stage: PipelineStage | null) => stage !== null && stage !== 'DRAFT_QUOTE';

/** Freshness: green under an hour old, red over 24 hours (counted from the opportunity's creation). */
export function freshness(createdAt: Date, now: Date): 'NEW' | 'STALE' | null {
  const age = now.getTime() - createdAt.getTime();
  return age < HOUR ? 'NEW' : age > 24 * HOUR ? 'STALE' : null;
}

/** When the opportunity entered its stage, from the timestamps Open Fieldwork keeps. */
export function stageSince(
  stage: PipelineStage,
  at: {
    createdAt: Date;
    updatedAt: Date;
    assessmentCreatedAt?: Date | null;
    assessmentCompletedAt?: Date | null;
    sentAt?: Date | null;
    changesRequestedAt?: Date | null;
  },
) {
  switch (stage) {
    case 'NEW_REQUEST':
    case 'DRAFT_QUOTE':
      return at.createdAt;
    case 'ASSESSMENT_UNSCHEDULED':
    case 'ASSESSMENT_SCHEDULED':
      return at.assessmentCreatedAt ?? at.updatedAt;
    case 'ASSESSMENT_COMPLETED':
      return at.assessmentCompletedAt ?? at.updatedAt;
    case 'AWAITING_RESPONSE':
      return at.sentAt ?? at.updatedAt;
    case 'CHANGES_REQUESTED':
      return at.changesRequestedAt ?? at.updatedAt;
  }
}

export type CardTask = { id: string; title: string; dueOn: string | null; completedAt: Date | null; createdAt: Date };
/**
 * A card shows one open task: the earliest due (the first created on a tie); with no due dates, the oldest created.
 * It is overdue when its due date is before today (company-local).
 */
export function cardTask<T extends CardTask>(tasks: T[], today: string) {
  const open = tasks.filter((task) => !task.completedAt);
  const dated = open
    .filter((task) => task.dueOn)
    .sort((a, b) => a.dueOn!.localeCompare(b.dueOn!) || a.createdAt.getTime() - b.createdAt.getTime());
  const task = dated[0] ?? [...open].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
  return task ? { ...task, overdue: !!task.dueOn && task.dueOn < today } : null;
}

export type PipelineSort = 'time_in_stage' | 'created' | 'value';
type Sortable = { id: string; createdAt: Date; stageSince: Date; valueCents: number | null };
/** Time in stage puts the longest-waiting first; created date the newest first; value the largest first. */
export function sortOpportunities<T extends Sortable>(items: T[], sort: PipelineSort): T[] {
  const tie = (a: T, b: T) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id);
  return [...items].sort((a, b) => {
    if (sort === 'time_in_stage') return a.stageSince.getTime() - b.stageSince.getTime() || tie(a, b);
    if (sort === 'value') return (b.valueCents ?? -1) - (a.valueCents ?? -1) || tie(a, b);
    return tie(a, b);
  });
}

/** Whether a task can be added or reopened within the limits of five open and five completed tasks. */
export function taskLimit(tasks: { completedAt: Date | null }[], adding: 'open' | 'completed') {
  const open = tasks.filter((task) => !task.completedAt).length,
    done = tasks.length - open;
  if (adding === 'open' && open >= MAX_OPEN_TASKS)
    return `An opportunity can have ${MAX_OPEN_TASKS} open tasks; complete or delete one first`;
  if (adding === 'completed' && done >= MAX_COMPLETED_TASKS)
    return `An opportunity keeps ${MAX_COMPLETED_TASKS} completed tasks; delete one first`;
  return null;
}

/** A company may add up to 25 stages of its own. */
export const MAX_CUSTOM_STAGES = 25;
export type CustomStage = {
  id: string;
  name: string;
  section: 'REQUEST' | 'QUOTE';
  afterStage: PipelineStage;
  position: number;
};
const quoteStages: PipelineStage[] = ['DRAFT_QUOTE', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED'];
/** The section a built-in stage belongs to. */
export const stageSection = (stage: PipelineStage): 'REQUEST' | 'QUOTE' =>
  quoteStages.includes(stage) ? 'QUOTE' : 'REQUEST';
/** The board's columns in order: each built-in stage, then the custom stages placed after it by position. */
export function boardColumns(custom: CustomStage[]) {
  return pipelineStages.flatMap(([key, label]) => [
    {
      key: key as string,
      label: label as string,
      custom: false,
      section: stageSection(key),
      afterStage: null as PipelineStage | null,
    },
    ...custom
      .filter((stage) => stage.afterStage === key)
      .sort((a, b) => a.position - b.position)
      .map((stage) => ({
        key: stage.id,
        label: stage.name,
        custom: true,
        section: stage.section,
        afterStage: stage.afterStage as PipelineStage | null,
      })),
  ]);
}
/**
 * The column a card shows in: the custom stage it was dropped into, while it is still in the built-in stage it was
 * dropped from; once the request or quote reaches another built-in state, the column of that built-in stage.
 */
export function cardColumn(
  stage: PipelineStage,
  placement: { stageId: string; systemStage: string } | null | undefined,
  stageIds: Set<string>,
) {
  return placement && placement.systemStage === stage && stageIds.has(placement.stageId) ? placement.stageId : stage;
}
