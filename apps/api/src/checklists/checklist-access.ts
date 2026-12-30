import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import {
  effectivePermissions,
  ownScheduleOnly,
  requirePermission,
  satisfies,
  type PermissionRequirement,
} from '../common/permissions';
import { ChecklistAnswer, progressFor, readDefinition } from './checklist-policy';
const person = { id: true, name: true } as const;
const client = { select: { id: true, name: true } } as const;
const property = { select: { id: true, name: true, address: true, city: true, postalCode: true } } as const;
export const instanceInclude = {
  templateRevision: true,
  submissions: { orderBy: { version: 'desc' as const }, take: 1, include: { savedBy: { select: person } } },
  visit: {
    include: {
      assignments: { select: { userId: true } },
      job: { select: { id: true, number: true, title: true, client, property } },
    },
  },
  assessment: {
    include: {
      assignments: { select: { userId: true } },
      request: { select: { id: true, title: true, client, property } },
    },
  },
} satisfies Prisma.ChecklistInstanceInclude;
export type FullInstance = Prisma.ChecklistInstanceGetPayload<{ include: typeof instanceInclude }>;
/** The work an office user must be able to edit to answer a form: the job for visits, the request for assessments. */
const workEdit = (instance: FullInstance): PermissionRequirement =>
  instance.visitId ? { area: 'jobs', level: 'EDIT' } : { area: 'requests', level: 'EDIT' };
const closed = (instance: FullInstance) =>
  ['COMPLETED', 'CANCELLED'].includes((instance.visit ?? instance.assessment)!.status);
/**
 * An office user limited to their own schedule answers the forms of work assigned to them when they may complete it
 * (not view-only), as field users do, until that work is completed.
 */
const answersOwnWork = (instance: FullInstance, actor: Actor) =>
  actor.role === 'OFFICE' &&
  ownScheduleOnly(actor) &&
  satisfies(effectivePermissions(actor), { schedule: 'COMPLETE_OWN' }) &&
  !!(instance.visit ?? instance.assessment)?.assignments.some((assignment) => assignment.userId === actor.id);
export function canEditInstance(instance: FullInstance, actor: Actor) {
  if (actor.role === 'FIELD') return !closed(instance);
  // Office users answer forms with edit access to the work.
  if (actor.role === 'ADMIN' || satisfies(effectivePermissions(actor), workEdit(instance))) return true;
  return answersOwnWork(instance, actor) && !closed(instance);
}
export async function accessibleInstance(tx: Prisma.TransactionClient, actor: Actor, instanceId: string, edit = false) {
  const instance = await tx.checklistInstance.findFirst({
    where: { id: instanceId, companyId: actor.companyId },
    include: instanceInclude,
  });
  if (
    !instance ||
    (actor.role === 'FIELD' &&
      !(instance.visit ?? instance.assessment)?.assignments.some((assignment) => assignment.userId === actor.id))
  )
    throw new NotFoundException('Checklist not found');
  // Viewing a form needs viewing its work (the job for visits, the request for assessments).
  requirePermission(actor, instance.visitId ? { area: 'jobs', level: 'VIEW' } : { area: 'requests', level: 'VIEW' });
  if (edit && !answersOwnWork(instance, actor)) requirePermission(actor, workEdit(instance));
  if (edit && !canEditInstance(instance, actor))
    throw new ForbiddenException('Completed checklist responses require office permission to edit');
  return instance;
}
export function presentInstance(instance: FullInstance, actor: Actor, submission = instance.submissions[0]) {
  const definition = readDefinition(instance.templateRevision.definition);
  const answers = (submission?.answers ?? {}) as Record<string, ChecklistAnswer>;
  return {
    id: instance.id,
    version: submission && submission !== instance.submissions[0] ? submission.version : instance.version,
    templateId: instance.templateId,
    templateRevisionId: instance.templateRevisionId,
    templateName: instance.templateRevision.name,
    targetType: instance.visitId ? 'VISIT' : 'ASSESSMENT',
    jobId: instance.jobId,
    visitId: instance.visitId,
    assessmentId: instance.assessmentId,
    definition,
    answers,
    savedAt: submission?.savedAt ?? null,
    savedBy: submission?.savedBy ?? null,
    progress: progressFor(definition, answers),
    canEdit: canEditInstance(instance, actor),
  };
}
