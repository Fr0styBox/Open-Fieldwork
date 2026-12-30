/**
 * Close collection follow-up on an invoice. An administrative closure that keeps the invoice's status, balance and
 * reports; automatic payment reminders stop until it is reopened, and payments can still be recorded. The API decides
 * what may be done; these helpers word it.
 */
export type FollowUpPerson = { id: string; name: string } | null;
export type FollowUpClosure = {
  id: string;
  reason: string;
  closedAt: string;
  closedBy: FollowUpPerson;
  reopenedAt: string | null;
  reopenedBy: FollowUpPerson;
  reopenReason: string | null;
};
/** `collectible`: the invoice is issued or partly paid with a balance (a closure stays on record after it is settled). */
export type CollectionFollowUp = {
  closed: boolean;
  current: FollowUpClosure | null;
  history: FollowUpClosure[];
  collectible: boolean;
  capabilities: { canClose: boolean; canReopen: boolean };
};

/** The card shows when follow-up can be closed, is closed, or was closed before. */
export const showFollowUp = (followUp: CollectionFollowUp | undefined | null) =>
  !!followUp && (followUp.closed || followUp.capabilities.canClose || followUp.history.length > 0);

/** "Closed 20 Oct by Asha: Disputed visit" with the caller's date formatting. */
export function closureLine(closure: FollowUpClosure, when: (iso: string) => string) {
  const closed = `Closed ${when(closure.closedAt)}${closure.closedBy ? ` by ${closure.closedBy.name}` : ''}: ${closure.reason}`;
  if (!closure.reopenedAt) return closed;
  return `${closed}. Reopened ${when(closure.reopenedAt)}${closure.reopenedBy ? ` by ${closure.reopenedBy.name}` : ''}${closure.reopenReason ? `: ${closure.reopenReason}` : ''}.`;
}

/** A reason is 1 to 500 characters once trimmed (the API checks again). */
export function reasonProblem(reason: string, required: boolean) {
  const text = reason.trim();
  if (!text) return required ? 'Give a reason, such as a dispute or a payment plan agreed with the client.' : null;
  return text.length > 500 ? 'Keep the reason to 500 characters.' : null;
}
