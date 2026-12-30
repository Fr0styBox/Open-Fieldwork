// The follow-up email after a job, its optional 0-10 survey question and the client's
// answer. Pure helpers; the API owns the rules (apps/api/src/work/job-follow-up-policy.ts).
export type FollowUpSettings = { auto: boolean; survey: boolean; question: string; canManage: boolean };
export type FollowUp = {
  id: string;
  createdAt: string;
  automatic: boolean;
  sentBy: string | null;
  survey: boolean;
  question: string | null;
  score: number | null;
  comment: string | null;
  respondedAt: string | null;
  status: string;
};
export type JobFollowUps = {
  recipients: string[];
  blocked: string | null;
  survey: boolean;
  question: string;
  items: FollowUp[];
};
export type PublicFollowUp = {
  company: string;
  question: string;
  answered: { score: number; comment: string | null; respondedAt: string } | null;
};

export const SCORES = Array.from({ length: 11 }, (_, score) => score);
export const COMMENT_MAX = 2000;

/** "Last follow-up survey": the newest follow-up that asked the question, answered or not. */
export const lastSurvey = (items: FollowUp[]) => items.find((item) => item.survey) ?? null;

/** "9/10" and the comment, or where the survey stands. */
export function surveyLabel(item: FollowUp) {
  if (!item.survey) return 'No survey';
  if (item.score === null) return 'Not answered yet';
  return `${item.score}/10${item.comment ? ` · “${item.comment}”` : ''}`;
}

/** Who sent it: "Sent automatically when the job closed" or "Sent by Asha". */
export const sentLabel = (item: FollowUp) =>
  item.automatic ? 'Sent automatically when the job closed' : `Sent by ${item.sentBy ?? 'a former team member'}`;

/** "Goes to a@example.invalid and b@example.invalid". */
export function recipientsLine(recipients: string[]) {
  if (!recipients.length) return '';
  const list =
    recipients.length > 1
      ? `${recipients.slice(0, -1).join(', ')} and ${recipients[recipients.length - 1]}`
      : recipients[0];
  return `Goes to ${list}`;
}

/** Why the answer cannot be sent yet, or null. */
export function answerProblem(score: number | null, comment: string) {
  if (score === null) return 'Choose a score from 0 to 10.';
  if (comment.trim().length > COMMENT_MAX)
    return `A comment is at most ${COMMENT_MAX.toLocaleString('en')} characters.`;
  return null;
}

/** The follow-ups that asked the survey question, with the answers. */
export type FollowUpReportRow = {
  id: string;
  clientId: string;
  clientName: string;
  jobId: string;
  jobNumber: number;
  jobTitle: string;
  sentAt: string;
  sentDate: string;
  question: string | null;
  score: number | null;
  comment: string | null;
  respondedAt: string | null;
  respondedDate: string | null;
  automatic: boolean;
  sentBy: string;
  status: string;
  outboxId?: string;
  hasCopy?: boolean;
};
export type FollowUpReport = {
  from: string | null;
  to: string | null;
  timeZone: string;
  columns: { key: string; label: string }[];
  truncated: boolean;
  summary: { sent: number; answered: number; averageScore: number | null };
  rows: FollowUpReportRow[];
};

/** "8.4 out of 10", or a dash before any answer. */
export const averageLabel = (average: number | null) =>
  average === null ? '—' : `${average.toLocaleString('en', { maximumFractionDigits: 1 })} out of 10`;
/** "3 of 5 answered (60%)". */
export function answeredLabel(summary: { sent: number; answered: number }) {
  if (!summary.sent) return 'No surveys sent';
  return `${summary.answered} of ${summary.sent} answered (${Math.round((summary.answered / summary.sent) * 100)}%)`;
}
