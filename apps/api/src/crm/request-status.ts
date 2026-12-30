import { Prisma } from '@prisma/client';
import { addDays, localDate, localMidnight } from '../time/time-policy';

/**
 * The status a request shows, derived from its stored status and
 * its assessment in the company time zone.
 * - Needs approval: booked online on a form that holds bookings for approval; its time is held.
 * - New: nothing scheduled (no assessment, or a cancelled one).
 * - Unscheduled: an assessment is required but has no date ("Schedule later").
 * - Today / Upcoming: the assessment is scheduled for today or later.
 * - Overdue: the assessment is not completed and its scheduled date has passed (from the next local day).
 * - Assessment completed, Converted, Archived: as stored. Converted and Archived are final.
 */
export const requestDisplayStatuses = [
  'NEEDS_APPROVAL',
  'NEW',
  'UNSCHEDULED',
  'TODAY',
  'UPCOMING',
  'OVERDUE',
  'ASSESSMENT_COMPLETED',
  'CONVERTED',
  'ARCHIVED',
] as const;
export type RequestDisplayStatus = (typeof requestDisplayStatuses)[number];
type AssessmentWhen = { status: string; startAt: Date | null; endAt: Date | null; anytime: boolean };

/** The local calendar days an assessment covers; an end exactly at midnight belongs to the previous day. */
function assessmentDays(assessment: { startAt: Date; endAt: Date; anytime: boolean }, timeZone: string) {
  const first = localDate(assessment.startAt, timeZone);
  const last = assessment.anytime ? first : localDate(new Date(assessment.endAt.getTime() - 1), timeZone);
  return { first, last };
}

export function requestDisplayStatus(
  request: { status: string; approvalPending?: boolean; assessment?: AssessmentWhen | null },
  now: Date,
  timeZone: string,
): RequestDisplayStatus {
  if (request.approvalPending && request.status === 'ASSESSMENT') return 'NEEDS_APPROVAL';
  if (request.status === 'CONVERTED' || request.status === 'ARCHIVED' || request.status === 'ASSESSMENT_COMPLETED')
    return request.status;
  const assessment = request.assessment;
  if (request.status !== 'ASSESSMENT' || !assessment || !['SCHEDULED', 'IN_PROGRESS'].includes(assessment.status))
    return 'NEW';
  if (!assessment.startAt || !assessment.endAt) return 'UNSCHEDULED';
  const today = localDate(now, timeZone);
  const { first, last } = assessmentDays(
    { startAt: assessment.startAt, endAt: assessment.endAt, anytime: assessment.anytime },
    timeZone,
  );
  if (last < today) return 'OVERDUE';
  return first > today ? 'UPCOMING' : 'TODAY';
}

/** A request with the status it shows next to the stored one. */
export const withDisplayStatus = <
  T extends { status: string; approvalPending?: boolean; assessment?: AssessmentWhen | null },
>(
  request: T,
  now: Date,
  timeZone: string,
) => ({ ...request, displayStatus: requestDisplayStatus(request, now, timeZone) });
/** What `requestDisplayStatus` reads from an assessment. */
export const assessmentWhenSelect = { status: true, startAt: true, endAt: true, anytime: true } as const;
export const companyTimeZone = async (db: { company: Prisma.CompanyDelegate }, companyId: string) =>
  (await db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } })).timeZone;

/** The same rules as a database filter, so list filters agree with the displayed status. */
export function requestDisplayWhere(
  status: RequestDisplayStatus,
  now: Date,
  timeZone: string,
): Prisma.ServiceRequestWhereInput {
  if (status === 'NEEDS_APPROVAL') return { status: 'ASSESSMENT', approvalPending: true };
  if (status === 'NEW' || status === 'ASSESSMENT_COMPLETED' || status === 'CONVERTED' || status === 'ARCHIVED')
    return { status };
  const today = localDate(now, timeZone);
  const todayStart = localMidnight(today, timeZone),
    tomorrowStart = localMidnight(addDays(today, 1), timeZone);
  const open = { status: { in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[] } };
  const assessment: Prisma.RequestAssessmentWhereInput =
    status === 'UNSCHEDULED'
      ? { ...open, startAt: null }
      : status === 'UPCOMING'
        ? { ...open, startAt: { gte: tomorrowStart } }
        : status === 'TODAY'
          ? { ...open, startAt: { lt: tomorrowStart }, endAt: { gt: todayStart } }
          : { ...open, endAt: { lte: todayStart } };
  return { status: 'ASSESSMENT', approvalPending: false, assessment };
}
