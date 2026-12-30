import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { ChecklistAnswer, progressFor, readDefinition } from './checklist-policy';
type Tx = Prisma.TransactionClient;
type Recorder = Pick<Actor, 'companyId'> & { id: string | null };
export async function attachChecklistVisit(
  tx: Tx,
  actor: Recorder,
  visitId: string,
  jobId: string,
  templateId: string,
  templateRevisionId: string,
) {
  const existing = await tx.checklistInstance.findUnique({ where: { visitId_templateId: { visitId, templateId } } });
  if (existing) return existing;
  const instance = await tx.checklistInstance.create({
    data: { companyId: actor.companyId, visitId, jobId, templateId, templateRevisionId },
  });
  await record(tx, actor, 'checklist.attached', 'checklistInstance', instance.id, {
    visitId,
    templateId,
    templateRevisionId,
  });
  return instance;
}
/** The actor may be automatic (a null id), as for an online booking. */
export async function attachChecklistAssessment(
  tx: Tx,
  actor: Recorder,
  assessmentId: string,
  templateId: string,
  templateRevisionId: string,
) {
  const existing = await tx.checklistInstance.findUnique({
    where: { assessmentId_templateId: { assessmentId, templateId } },
  });
  if (existing) return existing;
  const instance = await tx.checklistInstance.create({
    data: { companyId: actor.companyId, assessmentId, templateId, templateRevisionId },
  });
  await record(tx, actor, 'checklist.attached', 'checklistInstance', instance.id, {
    assessmentId,
    templateId,
    templateRevisionId,
  });
  return instance;
}
export async function bindChecklistJob(
  tx: Tx,
  actor: Recorder,
  jobId: string,
  templateId: string,
  templateRevisionId: string,
) {
  const binding = await tx.jobChecklistBinding.upsert({
    where: { jobId_templateId: { jobId, templateId } },
    update: {},
    create: { companyId: actor.companyId, jobId, templateId, templateRevisionId },
  });
  const visits = await tx.visit.findMany({
    where: { companyId: actor.companyId, jobId, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } },
    select: { id: true },
  });
  for (const visit of visits)
    await attachChecklistVisit(tx, actor, visit.id, jobId, templateId, binding.templateRevisionId);
  return binding;
}
export async function attachNewJobChecklists(tx: Tx, actor: Recorder, jobId: string) {
  const templates = await tx.checklistTemplate.findMany({
    where: { companyId: actor.companyId, active: true, autoAttachJobs: true },
  });
  for (const template of templates)
    if (template.currentRevisionId) await bindChecklistJob(tx, actor, jobId, template.id, template.currentRevisionId);
}
export async function attachNewVisitChecklists(tx: Tx, actor: Recorder, jobId: string, visitId: string) {
  const bindings = await tx.jobChecklistBinding.findMany({ where: { companyId: actor.companyId, jobId } });
  for (const binding of bindings)
    await attachChecklistVisit(tx, actor, visitId, jobId, binding.templateId, binding.templateRevisionId);
}
export async function attachNewAssessmentChecklists(tx: Tx, actor: Recorder, assessmentId: string) {
  const templates = await tx.checklistTemplate.findMany({
    where: { companyId: actor.companyId, active: true, autoAttachAssessments: true },
  });
  for (const template of templates)
    if (template.currentRevisionId)
      await attachChecklistAssessment(tx, actor, assessmentId, template.id, template.currentRevisionId);
}
export async function checklistCompletionStatus(
  tx: Tx,
  companyId: string,
  target: { visitId: string } | { assessmentId: string },
) {
  const instances = await tx.checklistInstance.findMany({
    where: { companyId, ...target },
    include: { templateRevision: true, submissions: { orderBy: { version: 'desc' }, take: 1 } },
  });
  const checklists = instances.map((instance) => ({
    id: instance.id,
    templateName: instance.templateRevision.name,
    ...progressFor(
      readDefinition(instance.templateRevision.definition),
      (instance.submissions[0]?.answers ?? {}) as Record<string, ChecklistAnswer>,
    ),
  }));
  return { complete: checklists.every((entry) => entry.missingRequired.length === 0), checklists };
}
export async function ensureChecklistCompletion(
  tx: Tx,
  actor: Actor,
  target: { visitId: string } | { assessmentId: string },
  completeAnyway: boolean,
) {
  const status = await checklistCompletionStatus(tx, actor.companyId, target);
  if (status.complete) return;
  if (!completeAnyway)
    throw new ConflictException({
      code: 'CHECKLIST_INCOMPLETE',
      message: 'Required checklist answers are missing. Save answers or explicitly complete anyway.',
      checklists: status.checklists,
    });
  // Shown in the activity feed; `target` words it.
  await record(
    tx,
    actor,
    'checklist.completion_override',
    'visitId' in target ? 'visit' : 'assessment',
    'visitId' in target ? target.visitId : target.assessmentId,
    { checklists: status.checklists, target: 'visitId' in target ? 'VISIT' : 'ASSESSMENT' },
  );
}
