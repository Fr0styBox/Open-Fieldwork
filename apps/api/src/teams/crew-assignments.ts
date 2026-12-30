import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { id } from '../common/validation';

type Tx = Prisma.TransactionClient;

/** Crews chosen in an assignment field; each adds its current active members. */
export const crewIdsField = z.array(id).max(20);

/**
 * The people to assign: those chosen directly plus every active member of the chosen crews, each once. Nothing links
 * the visit to the crew afterwards, so later crew changes leave it as it is.
 */
export async function withCrewMembers(tx: Tx, companyId: string, userIds: string[], crewIds: string[] = []) {
  if (!crewIds.length) return userIds;
  if (new Set(crewIds).size !== crewIds.length) throw new BadRequestException('Each crew can be chosen once');
  const crews = await tx.crew.findMany({
    where: { companyId, id: { in: crewIds } },
    select: { id: true, members: { where: { user: { active: true } }, select: { userId: true } } },
  });
  if (crews.length !== crewIds.length) throw new BadRequestException('A crew was not found');
  return [...new Set([...userIds, ...crews.flatMap((crew) => crew.members.map((member) => member.userId))])];
}

/** The schedule's crew filter: work assigned to any current member of the crew (office users only). */
export async function crewAssignmentFilter(tx: Tx | Prisma.TransactionClient, actor: Actor, crewId?: string) {
  if (!crewId) return {};
  if (actor.role === 'FIELD') throw new ForbiddenException('Field users see their own schedule');
  const crew = await tx.crew.findFirst({
    where: { id: crewId, companyId: actor.companyId },
    select: { members: { select: { userId: true } } },
  });
  if (!crew) throw new NotFoundException('Crew not found');
  return { assignments: { some: { userId: { in: crew.members.map((member) => member.userId) } } } };
}
