import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { id } from '../common/validation';
import { localDate, validLocalDate } from '../time/time-policy';
import { movedTimes, sameTimes, scheduleSnapshot, type VisitTimes } from './visit-schedule';

type Tx = Prisma.TransactionClient;

/** At most this many visits move in one request (a one-off job's visits fit easily). */
export const MAX_VISIT_MOVES = 100;
export const visitMoveInput = z
  .object({
    moves: z
      .array(z.object({ visitId: id, date: z.string().refine(validLocalDate, 'Use a YYYY-MM-DD date') }).strict())
      .min(1)
      .max(MAX_VISIT_MOVES),
  })
  .strict();
export type VisitMove = z.infer<typeof visitMoveInput>['moves'][number];

const active = ['SCHEDULED', 'IN_PROGRESS'] as const;

/**
 * The selected scheduled visits of a one-off job move to new local dates together. Each keeps its local start time,
 * its length, its team and its instructions; an anytime visit stays anytime. All move or none do. Returns the ids of
 * the visits whose times changed.
 */
export async function moveVisits(tx: Tx, actor: Actor, jobId: string, moves: VisitMove[], now = new Date()) {
  const job = await tx.job.findFirst({
    where: { id: jobId, companyId: actor.companyId },
    select: { id: true, status: true, recurringRule: true },
  });
  if (!job) throw new NotFoundException('Job not found');
  if (job.recurringRule)
    throw new ConflictException(
      "Only a one-off job's visits can be moved together; edit a recurring job's visits one at a time",
    );
  if (job.status !== 'ACTIVE') throw new ConflictException('Only active jobs can be rescheduled');
  if (new Set(moves.map((move) => move.visitId)).size !== moves.length)
    throw new BadRequestException('Each visit can be moved once');
  const { timeZone } = await tx.company.findUniqueOrThrow({
    where: { id: actor.companyId },
    select: { timeZone: true },
  });
  const today = localDate(now, timeZone);
  const visits = await tx.visit.findMany({
    where: { id: { in: moves.map((move) => move.visitId) }, companyId: actor.companyId, jobId },
    include: { assignments: true },
  });
  if (visits.length !== moves.length) throw new NotFoundException('A visit does not belong to this job');
  const plans = moves
    .map((move) => {
      const visit = visits.find((row) => row.id === move.visitId)!;
      if (visit.status !== 'SCHEDULED')
        throw new ConflictException(
          'Only scheduled visits can be moved; started, completed and cancelled visits keep their dates',
        );
      if (!visit.startAt || !visit.endAt)
        throw new ConflictException('An unscheduled visit is scheduled from the visit itself');
      // Visits move to future days; today counts.
      if (move.date < today) throw new BadRequestException('Visits move to today or a later day');
      const current: VisitTimes = { startAt: visit.startAt, endAt: visit.endAt, anytime: visit.anytime };
      return {
        visit,
        date: move.date,
        current,
        next: movedTimes(current, move.date, timeZone),
        users: visit.assignments.map((assignment) => assignment.userId),
      };
    })
    .filter((plan) => !sameTimes(plan.current, plan.next));
  // Conflicts are checked against the new times: with appointments that stay where they are, and among the moved visits.
  const moving = plans.map((plan) => plan.visit.id);
  for (const plan of plans) {
    if (plan.next.anytime || !plan.users.length) continue;
    const startAt = plan.next.startAt!,
      endAt = plan.next.endAt!;
    const overlap = {
      anytime: false,
      status: { in: [...active] },
      startAt: { lt: endAt },
      endAt: { gt: startAt },
      assignments: { some: { userId: { in: plan.users } } },
    };
    const visit = await tx.visit.findFirst({
      where: { companyId: actor.companyId, id: { notIn: moving }, ...overlap },
      select: { id: true },
    });
    if (visit)
      throw new ConflictException({
        message: `An assigned team member is already scheduled at the new time of the visit moved to ${plan.date}`,
        conflictingVisitId: visit.id,
        visitId: plan.visit.id,
      });
    const assessment = await tx.requestAssessment.findFirst({
      where: { companyId: actor.companyId, ...overlap },
      select: { id: true },
    });
    if (assessment)
      throw new ConflictException({
        message: `An assigned team member has an assessment at the new time of the visit moved to ${plan.date}`,
        conflictingAssessmentId: assessment.id,
        visitId: plan.visit.id,
      });
    const clash = plans.find(
      (other) =>
        other !== plan &&
        !other.next.anytime &&
        other.users.some((user) => plan.users.includes(user)) &&
        other.next.startAt! < endAt &&
        other.next.endAt! > startAt,
    );
    if (clash)
      throw new ConflictException({
        message: `The visits moved to ${plan.date} and ${clash.date} would overlap for the same team member`,
        visitId: plan.visit.id,
        conflictingVisitId: clash.visit.id,
      });
  }
  for (const plan of plans) {
    // As for a single reschedule, a client confirmation was given for the old time.
    const cleared = plan.visit.clientConfirmedAt;
    await tx.visit.update({
      where: { id: plan.visit.id },
      data: { ...plan.next, ...(cleared ? { clientConfirmedAt: null } : {}) },
    });
    await record(tx, actor, 'visit.updated', 'visit', plan.visit.id, {
      status: plan.visit.status,
      from: scheduleSnapshot(plan.current, timeZone),
      to: scheduleSnapshot(plan.next, timeZone),
      movedWithJob: true,
      ...(cleared ? { clientConfirmationCleared: cleared.toISOString() } : {}),
    });
  }
  if (plans.length)
    await record(tx, actor, 'job.visits_moved', 'job', jobId, {
      visits: plans.map((plan) => ({
        visitId: plan.visit.id,
        from: localDate(plan.current.startAt!, timeZone),
        to: plan.date,
      })),
    });
  return moving;
}
