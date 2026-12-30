import { BadRequestException, ConflictException } from '@nestjs/common';
import { InvoicingReminder } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { id } from '../common/validation';
import { json, Tx } from './invoicing-hooks';
import { dated } from '../scheduling/visit-schedule';
export const reminderRefsInput = z
  .array(z.object({ id, version: z.number().int().min(1) }).strict())
  .max(366)
  .refine((values) => new Set(values.map((value) => value.id)).size === values.length, 'Duplicate reminder reference');
export type ReminderRef = z.infer<typeof reminderRefsInput>[number];
export async function validateReminderRefs(tx: Tx, actor: Actor, jobId: string, refs: ReminderRef[] = []) {
  if (!refs.length) return [];
  const rows = await tx.invoicingReminder.findMany({
    where: { companyId: actor.companyId, jobId, id: { in: refs.map((ref) => ref.id) } },
    orderBy: { id: 'asc' },
  });
  if (rows.length !== refs.length)
    throw new BadRequestException('Selected reminders must belong to this company and job');
  if (rows.some((row) => row.state !== 'OPEN' || row.version !== refs.find((ref) => ref.id === row.id)!.version))
    throw new ConflictException('Selected reminder changed or is resolved; preview again');
  return rows;
}
export type CoverageVisit = { id: string; startAt: Date; status: string; invoiceVisit: unknown };
export function coversVisit(row: InvoicingReminder, visit: CoverageVisit) {
  return (
    row.coverage === 'JOB' ||
    (row.coverage === 'VISIT' && row.visitId === visit.id) ||
    (row.coverage === 'PERIOD' &&
      !!row.periodStart &&
      !!row.periodEnd &&
      visit.startAt >= row.periodStart &&
      visit.startAt < row.periodEnd)
  );
}
export function reminderResolutions(
  rows: InvoicingReminder[],
  basis: string,
  recurring: boolean,
  allVisits: CoverageVisit[],
  selectedIds: string[],
  periodStart: Date | null,
  periodEnd: Date | null,
) {
  return rows.map((row) => {
    let reason: string | null = null;
    if (!recurring) {
      if (row.coverage !== 'JOB') reason = 'JOB_COVERAGE_REQUIRED';
    } else if (basis === 'FIXED_PERIOD') {
      if (
        row.coverage !== 'PERIOD' ||
        !periodStart ||
        !periodEnd ||
        !row.periodStart ||
        !row.periodEnd ||
        periodStart > row.periodStart ||
        periodEnd < row.periodEnd
      )
        reason = 'PERIOD_NOT_FULLY_COVERED';
    } else {
      const covered = allVisits.filter((visit) => visit.status !== 'CANCELLED' && coversVisit(row, visit));
      if (!covered.length) reason = 'NO_COVERED_WORK';
      else if (covered.some((visit) => visit.status !== 'COMPLETED')) reason = 'INCOMPLETE_COVERED_VISITS';
      else if (covered.some((visit) => !visit.invoiceVisit && !selectedIds.includes(visit.id)))
        reason = 'PARTIAL_COVERAGE';
      else if (!covered.some((visit) => selectedIds.includes(visit.id))) reason = 'NO_NEW_COVERED_WORK';
    }
    return { id: row.id, willResolve: !reason, reason };
  });
}
export function previewFingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export async function resolveInvoicingReminders(
  tx: Tx,
  actor: Actor,
  invoice: {
    id: string;
    jobId: string | null;
    billingBasis: string | null;
    periodStart: Date | null;
    periodEnd: Date | null;
  },
  rows: InvoicingReminder[],
  selectedIds: string[],
  recurring: boolean,
  batch?: { batchId: string; invoiceIds: string[]; visitInvoiceIds?: Record<string, string> },
) {
  if (!invoice.jobId) return;
  const allVisits = (
    await tx.visit.findMany({
      where: { jobId: invoice.jobId, companyId: actor.companyId },
      include: { invoiceVisit: true },
    })
  ).filter(dated);
  const automatic = selectedIds.length
    ? await tx.invoicingReminder.findMany({
        where: {
          companyId: actor.companyId,
          jobId: invoice.jobId,
          source: { in: ['AFTER_VISIT', 'LATE_VISIT'] },
          state: 'OPEN',
          visitId: { in: selectedIds },
        },
      })
    : [];
  if (!recurring)
    automatic.push(
      ...(await tx.invoicingReminder.findMany({
        where: { companyId: actor.companyId, jobId: invoice.jobId, state: 'OPEN', coverage: 'JOB' },
      })),
    );
  const unique = [...new Map([...rows, ...automatic].map((row) => [row.id, row])).values()];
  const resolutions = reminderResolutions(
    unique,
    invoice.billingBasis ?? 'MANUAL',
    recurring,
    allVisits,
    selectedIds,
    invoice.periodStart,
    invoice.periodEnd,
  );
  const visitInvoice = (visitId: string) => batch?.visitInvoiceIds?.[visitId] ?? invoice.id;
  for (const resolution of resolutions.filter((value) => value.willResolve)) {
    const before = unique.find((row) => row.id === resolution.id)!;
    const targetInvoiceId = before.coverage === 'VISIT' && before.visitId ? visitInvoice(before.visitId) : invoice.id;
    const after = await tx.invoicingReminder.update({
      where: { id: resolution.id },
      data: {
        state: 'INVOICED',
        invoiceId: targetInvoiceId,
        resolutionReason: 'DRAFT_CREATED',
        resolvedAt: new Date(),
        resolvedById: actor.id,
        version: { increment: 1 },
      },
    });
    await record(tx, actor, 'invoicing.reminder_invoiced', 'invoicingReminder', after.id, {
      before: json(before),
      after: json(after),
      reason: 'DRAFT_CREATED',
      ...(batch ?? {}),
    });
  }
  // Link every invoice that billed covered work, including partial drafts that leave the reminder open.
  const links = unique.flatMap((row) => {
    const resolution = resolutions.find((value) => value.id === row.id)!,
      ids = new Set<string>();
    if (resolution.willResolve)
      ids.add(row.coverage === 'VISIT' && row.visitId ? visitInvoice(row.visitId) : invoice.id);
    if (invoice.billingBasis === 'FIXED_PERIOD') {
      if (
        row.coverage === 'PERIOD' &&
        invoice.periodStart &&
        invoice.periodEnd &&
        row.periodStart &&
        row.periodEnd &&
        row.periodStart < invoice.periodEnd &&
        row.periodEnd > invoice.periodStart
      )
        ids.add(invoice.id);
    } else if (recurring) {
      for (const visit of allVisits)
        if (selectedIds.includes(visit.id) && coversVisit(row, visit)) ids.add(visitInvoice(visit.id));
    } else if (row.coverage === 'JOB') ids.add(invoice.id);
    return [...ids].map((invoiceId) => ({
      companyId: actor.companyId,
      reminderId: row.id,
      jobId: invoice.jobId!,
      invoiceId,
    }));
  });
  if (links.length) await tx.invoicingReminderInvoice.createMany({ data: links, skipDuplicates: true });
}
