import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { id } from '../common/validation';
import { assigneeNames, fieldChanges } from '../crm/request-activity';
import { crewIdsField, withCrewMembers } from '../teams/crew-assignments';
import { addDays, localDate, localMidnight, validLocalDate } from '../time/time-policy';
import { movedTimes, sameTimes, scheduleSnapshot, type VisitTimes } from './visit-schedule';

type Tx = Prisma.TransactionClient;

/** At most this many appointments change in one request. */
export const MAX_BULK_APPOINTMENTS = 100;

/**
 * Several scheduled visits and assessments move to one day (each keeping its local start time and length; an anytime
 * one stays anytime; an unscheduled one becomes anytime that day) or to the unscheduled list, and/or get a new team,
 * all at once.
 */
export const bulkScheduleInput = z
  .object({
    visitIds: z.array(id).max(MAX_BULK_APPOINTMENTS).default([]),
    assessmentIds: z.array(id).max(MAX_BULK_APPOINTMENTS).default([]),
    date: z.string().refine(validLocalDate, 'Use a YYYY-MM-DD date').optional(),
    unschedule: z.literal(true).optional(),
    assignedUserIds: z.array(id).max(50).optional(),
    crewIds: crewIdsField.optional(),
  })
  .strict()
  .refine((value) => value.visitIds.length + value.assessmentIds.length > 0, 'Choose at least one appointment')
  .refine(
    (value) => value.visitIds.length + value.assessmentIds.length <= MAX_BULK_APPOINTMENTS,
    `Choose at most ${MAX_BULK_APPOINTMENTS} appointments`,
  )
  .refine((value) => !(value.date && value.unschedule), 'Choose a new day or the unscheduled list, not both')
  .refine(
    (value) =>
      value.date !== undefined ||
      value.unschedule ||
      value.assignedUserIds !== undefined ||
      value.crewIds !== undefined,
    'Choose a new day or a new team',
  );
export type BulkScheduleInput = z.infer<typeof bulkScheduleInput>;

const UNSCHEDULED: VisitTimes = { startAt: null, endAt: null, anytime: false };
/** Where one appointment goes: a new day keeps its clock time and length; with neither a day nor "unscheduled", it stays. */
export function bulkTimes(
  current: VisitTimes,
  input: Pick<BulkScheduleInput, 'date' | 'unschedule'>,
  timeZone: string,
): VisitTimes {
  if (input.unschedule) return UNSCHEDULED;
  if (!input.date) return current;
  if (!current.startAt || !current.endAt)
    return {
      startAt: localMidnight(input.date, timeZone),
      endAt: localMidnight(addDays(input.date, 1), timeZone),
      anytime: true,
    };
  return movedTimes(current, input.date, timeZone);
}

type Plan = {
  kind: 'visit' | 'assessment';
  id: string;
  label: string;
  current: VisitTimes;
  next: VisitTimes;
  before: string[];
  after: string[];
  confirmedAt: Date | null;
};
const overlaps = (a: VisitTimes, b: VisitTimes) =>
  !a.anytime &&
  !b.anytime &&
  !!a.startAt &&
  !!a.endAt &&
  !!b.startAt &&
  !!b.endAt &&
  a.startAt < b.endAt &&
  a.endAt > b.startAt;
const changedPlan = (plan: Plan) => !sameTimes(plan.current, plan.next) || plan.before.join() !== plan.after.join();

export async function bulkSchedule(tx: Tx, actor: Actor, input: BulkScheduleInput, now = new Date()) {
  if (
    new Set(input.visitIds).size !== input.visitIds.length ||
    new Set(input.assessmentIds).size !== input.assessmentIds.length
  )
    throw new BadRequestException('Each appointment can be chosen once');
  const { companyId } = actor;
  const { timeZone } = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  // Appointments move to a new day; today counts.
  if (input.date && input.date < localDate(now, timeZone))
    throw new BadRequestException('Appointments move to today or a later day');
  const [visits, assessments] = await Promise.all([
    tx.visit.findMany({
      where: { companyId, id: { in: input.visitIds } },
      include: { assignments: true, job: { select: { number: true, title: true } } },
    }),
    tx.requestAssessment.findMany({
      where: { companyId, id: { in: input.assessmentIds } },
      include: { assignments: true, request: { select: { title: true, status: true, approvalPending: true } } },
    }),
  ]);
  if (visits.length !== input.visitIds.length || assessments.length !== input.assessmentIds.length)
    throw new NotFoundException('An appointment was not found');
  // Names an appointment by its title and its day; in conflicts, the day it is on now (before the change).
  const label = (kind: 'visit' | 'assessment', title: string | null | undefined, startAt: Date | null, now = false) =>
    `${kind === 'visit' ? 'the visit' : 'the assessment'}${title ? ` “${title}”` : ''}${startAt ? (now ? ` (now on ${localDate(startAt, timeZone)})` : ` on ${localDate(startAt, timeZone)}`) : now ? ' (unscheduled now)' : ''}`;
  for (const visit of visits)
    if (visit.status !== 'SCHEDULED')
      throw new ConflictException({
        message: `Only scheduled appointments can be rescheduled or reassigned; ${label('visit', visit.job.title, visit.startAt)} is ${visit.status.toLowerCase().replace('_', ' ')}`,
        visitId: visit.id,
      });
  for (const assessment of assessments) {
    if (assessment.status !== 'SCHEDULED')
      throw new ConflictException({
        message: `Only scheduled appointments can be rescheduled or reassigned; ${label('assessment', assessment.request.title, assessment.startAt)} is ${assessment.status.toLowerCase().replace('_', ' ')}`,
        assessmentId: assessment.id,
      });
    if (assessment.request.status === 'ARCHIVED')
      throw new ConflictException({
        message: 'Archived request assessments cannot be updated',
        assessmentId: assessment.id,
      });
    // A booking awaiting approval keeps its held time until it is accepted or declined.
    if (assessment.request.approvalPending)
      throw new ConflictException({
        code: 'BOOKING_PENDING',
        message: 'Accept or decline the online booking on its request first',
        assessmentId: assessment.id,
      });
  }
  const reassign = input.assignedUserIds !== undefined || input.crewIds !== undefined;
  const team = reassign
    ? [...new Set(await withCrewMembers(tx, companyId, input.assignedUserIds ?? [], input.crewIds))].sort()
    : null;
  if (team) {
    if (!team.length) throw new BadRequestException('Choose at least one team member');
    if ((await tx.user.count({ where: { companyId, active: true, id: { in: team } } })) !== team.length)
      throw new BadRequestException('Invalid assignee');
  }
  const plans: Plan[] = [
    ...visits.map((visit) => {
      const current = { startAt: visit.startAt, endAt: visit.endAt, anytime: visit.anytime },
        before = visit.assignments.map((row) => row.userId).sort();
      return {
        kind: 'visit' as const,
        id: visit.id,
        label: label('visit', visit.job.title, visit.startAt, true),
        current,
        next: bulkTimes(current, input, timeZone),
        before,
        after: team ?? before,
        confirmedAt: visit.clientConfirmedAt,
      };
    }),
    ...assessments.map((assessment) => {
      const current = { startAt: assessment.startAt, endAt: assessment.endAt, anytime: assessment.anytime },
        before = assessment.assignments.map((row) => row.userId).sort();
      return {
        kind: 'assessment' as const,
        id: assessment.id,
        label: label('assessment', assessment.request.title, assessment.startAt, true),
        current,
        next: bulkTimes(current, input, timeZone),
        before,
        after: team ?? before,
        confirmedAt: assessment.clientConfirmedAt,
      };
    }),
  ];
  // Conflicts are checked against the new times and teams: with appointments that stay as they are, and among the chosen ones.
  const active = { in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[] };
  for (const plan of plans.filter(changedPlan)) {
    if (!plan.after.length || plan.next.anytime || !plan.next.startAt || !plan.next.endAt) continue;
    const overlap = {
      companyId,
      anytime: false,
      status: active,
      startAt: { lt: plan.next.endAt },
      endAt: { gt: plan.next.startAt },
      assignments: { some: { userId: { in: plan.after } } },
    };
    const visit = await tx.visit.findFirst({
      where: { ...overlap, id: { notIn: input.visitIds } },
      select: { id: true },
    });
    if (visit)
      throw new ConflictException({
        message: `An assigned team member is already scheduled at the new time of ${plan.label}`,
        conflictingVisitId: visit.id,
        [`${plan.kind}Id`]: plan.id,
      });
    const assessment = await tx.requestAssessment.findFirst({
      where: { ...overlap, id: { notIn: input.assessmentIds } },
      select: { id: true },
    });
    if (assessment)
      throw new ConflictException({
        message: `An assigned team member has an assessment at the new time of ${plan.label}`,
        conflictingAssessmentId: assessment.id,
        [`${plan.kind}Id`]: plan.id,
      });
    const clash = plans.find(
      (other) =>
        other !== plan && other.after.some((user) => plan.after.includes(user)) && overlaps(other.next, plan.next),
    );
    if (clash)
      throw new ConflictException({
        message: `${plan.label.charAt(0).toUpperCase()}${plan.label.slice(1)} and ${clash.label} would overlap for the same team member`,
        [`${plan.kind}Id`]: plan.id,
      });
  }
  const changed = plans.filter(changedPlan);
  for (const plan of changed) {
    const rescheduled = !sameTimes(plan.current, plan.next),
      reassigned = plan.before.join() !== plan.after.join();
    const data = {
      ...(rescheduled ? plan.next : {}),
      ...(reassigned ? { assignments: { deleteMany: {}, create: plan.after.map((userId) => ({ userId })) } } : {}),
    };
    if (plan.kind === 'visit') {
      // As for a single reschedule, a client confirmation was given for the old time.
      const cleared = rescheduled ? plan.confirmedAt : null;
      await tx.visit.update({
        where: { id: plan.id },
        data: { ...data, ...(cleared ? { clientConfirmedAt: null } : {}) },
      });
      await record(tx, actor, 'visit.updated', 'visit', plan.id, {
        status: 'SCHEDULED',
        bulk: true,
        ...(rescheduled
          ? { from: scheduleSnapshot(plan.current, timeZone), to: scheduleSnapshot(plan.next, timeZone) }
          : {}),
        ...(reassigned ? { assignedUserIds: { from: plan.before, to: plan.after } } : {}),
        ...(cleared ? { clientConfirmationCleared: cleared.toISOString() } : {}),
      });
    } else {
      // An assessment's client confirmation was for the old time too.
      const cleared = rescheduled ? plan.confirmedAt : null;
      await tx.requestAssessment.update({
        where: { id: plan.id },
        data: { ...data, ...(cleared ? { clientConfirmedAt: null } : {}) },
      });
      await record(tx, actor, 'assessment.updated', 'assessment', plan.id, {
        status: 'SCHEDULED',
        bulk: true,
        ...(cleared ? { clientConfirmationCleared: cleared.toISOString() } : {}),
        ...(rescheduled
          ? {
              scheduleBefore: scheduleSnapshot(plan.current, timeZone),
              scheduleAfter: scheduleSnapshot(plan.next, timeZone),
            }
          : {}),
        // Previous and updated values of everything this edit changed.
        changes: fieldChanges([
          ['schedule', scheduleSnapshot(plan.current, timeZone), scheduleSnapshot(plan.next, timeZone)],
          [
            'assignees',
            await assigneeNames(tx, companyId, plan.before),
            await assigneeNames(tx, companyId, plan.after),
          ],
        ]),
      });
    }
  }
  const summary = {
    visits: changed.filter((plan) => plan.kind === 'visit').map((plan) => plan.id),
    assessments: changed.filter((plan) => plan.kind === 'assessment').map((plan) => plan.id),
    unchanged: plans.length - changed.length,
  };
  if (changed.length)
    await record(tx, actor, 'schedule.bulk_updated', 'company', companyId, {
      ...summary,
      ...(input.date ? { date: input.date } : {}),
      ...(input.unschedule ? { unscheduled: true } : {}),
      ...(team ? { assignedUserIds: team } : {}),
    });
  return summary;
}
