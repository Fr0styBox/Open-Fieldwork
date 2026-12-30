import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { localDate } from '../time/time-policy';
import { movedTimes, sameTimes, scheduleSnapshot, type VisitTimes } from './visit-schedule';

type Tx = Prisma.TransactionClient;
type Validate = (
  tx: Tx,
  companyId: string,
  times: VisitTimes,
  userIds: string[],
  exceptVisitId?: string,
) => Promise<void>;

/**
 * After a visit is edited, its time of day and its team can be applied to the job's later visits. "Later" means
 * scheduled (not started, completed or cancelled) visits of the same job dated after the edited visit's original
 * start. Each keeps its own date; a timed visit takes the new start time and length, and an anytime edit makes them
 * anytime on their days. Conflicts refuse the whole edit. Returns how many visits changed.
 */
export async function applyToLaterVisits(
  tx: Tx,
  actor: Actor,
  edited: { id: string; jobId: string; startAt: Date | null },
  change: { times?: VisitTimes; userIds?: string[] },
  timeZone: string,
  validate: Validate,
) {
  if (!edited.startAt) throw new ConflictException('Schedule this visit before updating future visits');
  if (!change.times && !change.userIds)
    throw new BadRequestException('Only a new time of day or team applies to future visits');
  if (change.times && !change.times.startAt)
    throw new ConflictException('Future visits keep their dates; unschedule this visit on its own');
  const later = await tx.visit.findMany({
    where: {
      companyId: actor.companyId,
      jobId: edited.jobId,
      id: { not: edited.id },
      status: 'SCHEDULED',
      startAt: { gt: edited.startAt },
    },
    include: { assignments: true },
    orderBy: { startAt: 'asc' },
  });
  let changed = 0;
  for (const visit of later) {
    const day = localDate(visit.startAt!, timeZone);
    const current: VisitTimes = { startAt: visit.startAt, endAt: visit.endAt, anytime: visit.anytime };
    const next = change.times ? movedTimes(change.times, day, timeZone) : current;
    const before = visit.assignments.map((assignment) => assignment.userId).sort();
    const team = change.userIds ?? before;
    const rescheduled = !sameTimes(current, next),
      reassigned = before.join() !== [...team].sort().join();
    if (!rescheduled && !reassigned) continue;
    try {
      await validate(tx, actor.companyId, next, team, visit.id);
    } catch (error) {
      // Name the visit that cannot take the change.
      if (error instanceof HttpException) {
        const response = error.getResponse();
        const detail =
          typeof response === 'object' && response
            ? (response as Record<string, unknown>)
            : { message: String(response) };
        throw new ConflictException({
          ...detail,
          message: `The visit on ${day}: ${String(detail.message)}`,
          visitId: visit.id,
        });
      }
      throw error;
    }
    const cleared = rescheduled ? visit.clientConfirmedAt : null;
    await tx.visit.update({
      where: { id: visit.id },
      data: {
        ...(rescheduled ? next : {}),
        ...(cleared ? { clientConfirmedAt: null } : {}),
        ...(reassigned ? { assignments: { deleteMany: {}, create: team.map((userId) => ({ userId })) } } : {}),
      },
    });
    await record(tx, actor, 'visit.updated', 'visit', visit.id, {
      status: visit.status,
      appliedFrom: edited.id,
      ...(rescheduled ? { from: scheduleSnapshot(current, timeZone), to: scheduleSnapshot(next, timeZone) } : {}),
      ...(reassigned ? { assignedUserIds: { from: before, to: [...team].sort() } } : {}),
      ...(cleared ? { clientConfirmationCleared: cleared.toISOString() } : {}),
    });
    changed++;
  }
  return changed;
}
