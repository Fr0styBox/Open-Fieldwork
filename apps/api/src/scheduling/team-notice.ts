import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { enqueue } from '../common/prisma';

type Tx = Prisma.TransactionClient;

/**
 * When staff ask for it, the team members newly assigned to a dated visit or assessment get an email naming the
 * client, the address, the time and a link. Nobody is emailed about an unscheduled appointment, nor again when they
 * were already assigned. The email goes through the outbox and re-checks the appointment
 * when it is sent.
 */
export const teamNoticeField = z.boolean().optional();
export const teamNoticePayload = z
  .object({
    kind: z.enum(['VISIT', 'ASSESSMENT', 'TASK']),
    id: z.string().min(1).max(100),
    userIds: z.array(z.string().min(1).max(100)).min(1).max(100),
  })
  .strict();
export type TeamNoticeKind = z.infer<typeof teamNoticePayload>['kind'];

/** The people to tell: those assigned now who were not assigned before. */
export const newlyAssigned = (before: string[], after: string[]) =>
  [...new Set(after)].filter((userId) => !before.includes(userId)).sort();

export async function queueTeamNotice(
  tx: Tx,
  companyId: string,
  kind: TeamNoticeKind,
  id: string,
  userIds: string[],
  dated: boolean,
) {
  if (!dated || !userIds.length) return null;
  return enqueue(tx, companyId, 'team.assignment_notice', { kind, id, userIds: [...new Set(userIds)].sort() });
}
