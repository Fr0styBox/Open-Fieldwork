// What a request and its assessment show. Pure helpers.
export type AssessmentState = { status: string; startAt?: string | null };

/** An open assessment without a date reads as Unscheduled instead of Scheduled. */
export const assessmentBadge = (assessment: AssessmentState) =>
  !assessment.startAt && assessment.status === 'SCHEDULED' ? 'UNSCHEDULED' : assessment.status;

/** The status a request shows: the API's derived status, else the stored one. */
export const requestBadge = (request: { status: string; displayStatus?: string }) =>
  request.displayStatus ?? request.status;

/** Requests that need someone to act: bookings awaiting approval, overdue or unscheduled assessments, and completed assessments awaiting a decision. */
export function requestAttention(requests: { status: string; displayStatus?: string }[]) {
  const count = (status: string) => requests.filter((request) => requestBadge(request) === status).length;
  return {
    approval: count('NEEDS_APPROVAL'),
    overdue: count('OVERDUE'),
    unscheduled: count('UNSCHEDULED'),
    assessed: count('ASSESSMENT_COMPLETED'),
    today: count('TODAY'),
  };
}
