// Pure rules for moving cards on the sales pipeline board. Moving a card triggers the stage's action (schedule an
// assessment, complete it, create a quote, send it); backwards moves are not supported.
import { mailFor, mailNotDelivered } from './mail-delivery';

export type StageKey =
  | 'NEW_REQUEST'
  | 'ASSESSMENT_UNSCHEDULED'
  | 'ASSESSMENT_SCHEDULED'
  | 'ASSESSMENT_COMPLETED'
  | 'DRAFT_QUOTE'
  | 'AWAITING_RESPONSE'
  | 'CHANGES_REQUESTED';
export const stageOrder: StageKey[] = [
  'NEW_REQUEST',
  'ASSESSMENT_UNSCHEDULED',
  'ASSESSMENT_SCHEDULED',
  'ASSESSMENT_COMPLETED',
  'DRAFT_QUOTE',
  'AWAITING_RESPONSE',
  'CHANGES_REQUESTED',
];
export type MoveAction =
  | { action: 'add-unscheduled-assessment'; title: string; text: string; confirm: string }
  | { action: 'schedule-assessment' }
  | { action: 'complete-assessment'; title: string; text: string; confirm: string }
  | { action: 'create-quote'; title: string; text: string; confirm: string }
  | { action: 'send-quote'; title: string; text: string; confirm: string }
  | { action: 'request-changes'; title: string; text: string; confirm: string };
export type MoveResult = MoveAction | { refused: string } | null;
/** What the board knows about the card's request: whether it has an assessment and whether that has a date. */
export type MoveCard = {
  kind: 'request' | 'quote';
  stage: StageKey;
  assessment?: 'none' | 'unscheduled' | 'scheduled';
  approvalPending?: boolean;
};

const BACKWARDS = 'Cards only move forward. They go back on their own when the request or quote changes.';
/**
 * The action a card dropped on a stage starts, or why it cannot move there. Dropping on its own stage does nothing.
 * Requests can add an assessment to schedule later, schedule it, complete it, or become a quote; quotes can be sent
 * and then marked as changes requested. Moves that skip a required step say which step comes first.
 */
export function stageMove(card: MoveCard, target: StageKey): MoveResult {
  if (target === card.stage) return null;
  if (stageOrder.indexOf(target) < stageOrder.indexOf(card.stage)) return { refused: BACKWARDS };
  // An online booking held for approval is accepted or declined on the request first.
  if (card.approvalPending) return { refused: 'Accept or decline this online booking on the request first.' };
  if (card.kind === 'request') {
    if (target === 'ASSESSMENT_UNSCHEDULED')
      return {
        action: 'add-unscheduled-assessment',
        title: 'Add an assessment',
        text: 'Add an assessment to this request without a date. It waits in the schedule’s unscheduled drawer until someone picks a time.',
        confirm: 'Add assessment',
      };
    if (target === 'ASSESSMENT_SCHEDULED') return { action: 'schedule-assessment' };
    if (target === 'ASSESSMENT_COMPLETED') {
      if (card.assessment !== 'scheduled')
        return {
          refused:
            card.assessment === 'unscheduled'
              ? 'Give the assessment a date before completing it.'
              : 'Schedule an assessment before completing it.',
        };
      return {
        action: 'complete-assessment',
        title: 'Complete the assessment',
        text: 'Mark this request’s assessment as completed. Its checklists keep their answers.',
        confirm: 'Complete assessment',
      };
    }
    if (target === 'DRAFT_QUOTE')
      return {
        action: 'create-quote',
        title: 'Create a quote',
        text: 'Convert this request into a draft quote. The opportunity continues as the quote, with its salesperson and tasks.',
        confirm: 'Create quote',
      };
    return { refused: 'Create a quote from this request first.' };
  }
  if (target === 'AWAITING_RESPONSE')
    return {
      action: 'send-quote',
      title: 'Mark as sent',
      text: `Mark this quote as awaiting the client’s response and queue its message ${mailFor()}.${mailNotDelivered('client')}`,
      confirm: 'Mark as sent',
    };
  if (target === 'CHANGES_REQUESTED') {
    if (card.stage === 'DRAFT_QUOTE') return { refused: 'Send the quote before recording requested changes.' };
    return {
      action: 'request-changes',
      title: 'Changes requested',
      text: 'Record that the client asked for changes. The quote leaves the client portal until it is edited and sent again.',
      confirm: 'Record changes requested',
    };
  }
  return { refused: BACKWARDS };
}
/** A board card as the move rules see it: its request's assessment follows from the stage it is in. */
export const moveCard = (card: {
  kind: 'request' | 'quote';
  stage: StageKey;
  approvalPending?: boolean;
}): MoveCard => ({
  kind: card.kind,
  stage: card.stage,
  approvalPending: card.approvalPending,
  assessment:
    card.kind !== 'request'
      ? undefined
      : card.stage === 'ASSESSMENT_SCHEDULED' || card.stage === 'ASSESSMENT_COMPLETED'
        ? 'scheduled'
        : card.stage === 'ASSESSMENT_UNSCHEDULED'
          ? 'unscheduled'
          : 'none',
});
/** The stages a card can be moved to from its brief (the keyboard way to do what dragging does). */
export const forwardStages = (card: MoveCard) =>
  stageOrder.filter((stage) => {
    const move = stageMove(card, stage);
    return !!move && !('refused' in move);
  });
