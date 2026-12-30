import { newInvoiceView } from '../operations/document-settings';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Actor, clientProperty, documentInclude, nextNumber, office } from '../common/access';
import { calculateMoney } from '../common/money';
import { PrismaService, record } from '../common/prisma';
import { transferToInvoice } from '../operations/custom-fields';
import { date, id, parse } from '../common/validation';
import { periodsOverlap, priceVisitCycle } from './billing-pricing';
import {
  reminderRefsInput,
  validateReminderRefs,
  reminderResolutions,
  resolveInvoicingReminders,
  previewFingerprint,
  coversVisit,
  ReminderRef,
} from '../invoicing/invoicing-billing';
import { Tx } from '../invoicing/invoicing-hooks';
import {
  fixedPeriodClaims,
  invoiceDocumentInclude,
  invoiceProjection,
  jobInvoiceWhere,
  lockBillingJobs,
  syncIndividualInvoice,
} from './billing-ledger';
import { applyQuoteDeposits } from './deposits';
import { dated } from '../scheduling/visit-schedule';
const cycleInput = z
  .object({
    idempotencyKey: z.string().min(8).max(100),
    visitIds: z.array(id).min(1).max(52).optional(),
    periodStart: date.optional(),
    periodEnd: date.optional(),
    dueAt: date.optional(),
    reminders: reminderRefsInput.optional(),
    previewToken: z.string().length(64).optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const hasPeriod = input.periodStart !== undefined || input.periodEnd !== undefined;
    if (Boolean(input.visitIds) === hasPeriod || (hasPeriod && (!input.periodStart || !input.periodEnd)))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Select visitIds or both periodStart and periodEnd',
      });
    if (input.visitIds && new Set(input.visitIds).size !== input.visitIds.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Visit selection contains duplicates',
      });
    if (input.periodStart && input.periodEnd) {
      const length = new Date(input.periodEnd).getTime() - new Date(input.periodStart).getTime();
      if (length <= 0 || length > 366 * 86400000)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Billing period must be positive and at most 366 days',
        });
    }
  });
const invoiceInclude = {
  ...invoiceDocumentInclude,
  billedVisits: { select: { visitId: true, serviceDate: true } },
};
const priceLines = (
  lines: {
    name: string;
    quantity: { toString(): string };
    unitPriceCents: number;
    unitCostCents: number;
    taxable: boolean;
  }[],
) =>
  lines.map((line) => ({
    name: line.name,
    quantity: Number(line.quantity),
    unitPriceCents: line.unitPriceCents,
    unitCostCents: line.unitCostCents,
    taxable: line.taxable,
  }));

@Injectable()
export class BillingService {
  constructor(private readonly db: PrismaService) {}
  private token(
    job: { id: string; title: string; billingBasis: string },
    amounts: unknown,
    rows: {
      id: string;
      version: number;
      coverage: string;
      visitId: string | null;
      periodStart: Date | null;
      periodEnd: Date | null;
    }[],
    visitIds: string[],
    periodStart: Date | null,
    periodEnd: Date | null,
    coverageVisits: { id: string; startAt: Date; status: string; invoiceVisit: { invoiceId: string } | null }[] = [],
  ) {
    return previewFingerprint({
      jobId: job.id,
      title: job.title,
      basis: job.billingBasis,
      amounts,
      reminders: rows
        .map((row) => ({
          id: row.id,
          version: row.version,
          coverage: row.coverage,
          visitId: row.visitId,
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      visitIds: [...visitIds].sort(),
      periodStart,
      periodEnd,
      coverageVisits: coverageVisits
        .map((visit) => ({
          id: visit.id,
          startAt: visit.startAt,
          status: visit.status,
          invoiceId: visit.invoiceVisit?.invoiceId ?? null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    });
  }
  async previewReminders(
    actor: Actor,
    input: { reminders: ReminderRef[]; visitIds?: string[]; periodStart?: string; periodEnd?: string },
  ) {
    office(actor);
    return this.db.$transaction(
      async (tx) => {
        const first = await tx.invoicingReminder.findFirst({
          where: { id: input.reminders[0].id, companyId: actor.companyId },
        });
        if (!first) throw new NotFoundException('Invoicing reminder not found');
        const job = await tx.job.findFirstOrThrow({
          where: { id: first.jobId, companyId: actor.companyId },
          include: { lineItems: { orderBy: { position: 'asc' } }, invoices: { select: { id: true } } },
        });
        const reminders = await validateReminderRefs(tx, actor, job.id, input.reminders);
        // Unscheduled visits have no service date and are never billed.
        const allVisits = (
          await tx.visit.findMany({
            where: { jobId: job.id, companyId: actor.companyId },
            include: { invoiceVisit: true },
            orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
          })
        ).filter(dated);
        const covered = allVisits.filter((visit) => reminders.some((row) => coversVisit(row, visit)));
        const visits = covered.map((visit) => ({
          id: visit.id,
          startAt: visit.startAt,
          status: visit.status,
          reserved: !!visit.invoiceVisit,
        }));
        const kind = job.recurringRule ? 'RECURRING' : 'ONE_OFF';
        const base = { jobId: job.id, kind, visits };
        let periodStart: Date | null = input.periodStart ? new Date(input.periodStart) : null,
          periodEnd: Date | null = input.periodEnd ? new Date(input.periodEnd) : null;
        let visitIds =
          input.visitIds ??
          covered.filter((visit) => visit.status === 'COMPLETED' && !visit.invoiceVisit).map((visit) => visit.id);
        try {
          if (job.status === 'ARCHIVED') throw new ConflictException('JOB_ARCHIVED');
          if (job.recurringRule && job.billingBasis === 'MANUAL') throw new ConflictException('BILLING_NOT_CONFIGURED');
          let amounts: ReturnType<typeof calculateMoney>;
          let selection: { visitIds?: string[]; periodStart?: string; periodEnd?: string } = {};
          if (!job.recurringRule) {
            if (await tx.jobInstallment.count({ where: { jobId: job.id } }))
              throw new ConflictException('ONE_OFF_SCHEDULED');
            if (await tx.invoice.count({ where: jobInvoiceWhere(actor.companyId, job.id) }))
              throw new ConflictException('ONE_OFF_ALREADY_INVOICED');
            if (
              reminders.some((row) => row.coverage !== 'JOB') ||
              input.visitIds ||
              input.periodStart ||
              input.periodEnd
            )
              throw new BadRequestException('One-off billing uses whole-job coverage');
            amounts = calculateMoney(priceLines(job.lineItems), job.taxBps, job.discountCents, job.discountBps);
            visitIds = [];
          } else {
            if (job.billingBasis === 'FIXED_PERIOD') {
              if (reminders.length !== 1 || reminders[0].coverage !== 'PERIOD' || input.visitIds)
                throw new BadRequestException('Select exactly one fixed-period reminder');
              periodStart ??= reminders[0].periodStart;
              periodEnd ??= reminders[0].periodEnd;
              selection = { periodStart: periodStart!.toISOString(), periodEnd: periodEnd!.toISOString() };
              if (
                periodStart!.getTime() !== reminders[0].periodStart!.getTime() ||
                periodEnd!.getTime() !== reminders[0].periodEnd!.getTime()
              )
                throw new BadRequestException("Fixed-period selection must match the reminder's exact service window");
            } else
              selection =
                input.periodStart || input.periodEnd
                  ? { periodStart: input.periodStart, periodEnd: input.periodEnd }
                  : { visitIds };
            const parsed = parse(cycleInput, { ...selection, idempotencyKey: 'preview-only' });
            const description = await this.describeCycle(tx, actor, job, parsed);
            amounts = description.amounts;
            visitIds = description.visits.map((visit) => visit.id);
            periodStart = description.periodStart;
            periodEnd = description.periodEnd;
            if (description.visits.some((visit) => !reminders.some((row) => coversVisit(row, visit))))
              throw new BadRequestException('Selected visits are outside reminder coverage');
          }
          if (!amounts.lineItems.length) throw new BadRequestException('Add job prices before billing');
          const previewToken = this.token(
            job,
            amounts,
            reminders,
            visitIds,
            periodStart,
            periodEnd,
            job.recurringRule ? covered : [],
          );
          const { lineItems, ...totals } = amounts;
          return {
            ...base,
            eligible: true,
            reasons: [],
            createRequest: {
              path: `/jobs/${job.id}/${job.recurringRule ? 'billing-invoices' : 'invoice'}`,
              body: { ...selection, reminders: input.reminders, previewToken },
            },
            totals,
            lineItems,
            resolutions: reminderResolutions(
              reminders,
              job.billingBasis,
              !!job.recurringRule,
              allVisits,
              visitIds,
              periodStart,
              periodEnd,
            ),
            previewToken,
          };
        } catch (error) {
          // Only a refused rule is a reason (the pricing rules throw a plain Error); a database or programming error is not.
          const refused =
            error instanceof BadRequestException ||
            error instanceof ConflictException ||
            (error instanceof Error && error.constructor === Error);
          if (!refused) throw error;
          return {
            ...base,
            eligible: false,
            reasons: [error.message],
            createRequest: null,
            totals: null,
            lineItems: [],
            resolutions: reminderResolutions(
              reminders,
              job.billingBasis,
              !!job.recurringRule,
              allVisits,
              visitIds,
              periodStart,
              periodEnd,
            ),
            previewToken: null,
          };
        }
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  createCycle(actor: Actor, jobId: string, body: unknown) {
    office(actor);
    const input = parse(cycleInput, body);
    return this.db.serial(async (tx) => {
      await lockBillingJobs(tx, actor.companyId, [jobId]);
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: actor.companyId },
        include: { lineItems: { orderBy: { position: 'asc' } } },
      });
      if (!job) throw new NotFoundException('Job not found');
      if (!job.recurringRule || job.billingBasis === 'MANUAL')
        throw new ConflictException('Choose per-visit or fixed-period billing before creating a cycle invoice');
      if (job.status === 'ARCHIVED') throw new ConflictException('Archived jobs cannot be invoiced');
      if (job.billingBasis === 'FIXED_PERIOD' && input.visitIds)
        throw new BadRequestException('Fixed-period billing requires periodStart and periodEnd');
      const periodStart = input.periodStart ? new Date(input.periodStart) : null;
      const periodEnd = input.periodEnd ? new Date(input.periodEnd) : null;
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify({
            jobId,
            basis: job.billingBasis,
            visitIds: input.visitIds ? [...input.visitIds].sort() : null,
            periodStart: periodStart?.toISOString() ?? null,
            periodEnd: periodEnd?.toISOString() ?? null,
            dueAt: input.dueAt ? new Date(input.dueAt).toISOString() : null,
            ...(input.reminders?.length
              ? {
                  reminders: [...input.reminders].sort((a, b) => a.id.localeCompare(b.id)),
                  previewToken: input.previewToken ?? null,
                }
              : {}),
          }),
        )
        .digest('hex');
      const billingKey = `cycle:${input.idempotencyKey}`;
      const existing = await tx.invoice.findUnique({
        where: {
          companyId_billingKey: { companyId: actor.companyId, billingKey },
        },
        include: invoiceInclude,
      });
      if (existing) {
        if (existing.billingFingerprint !== fingerprint)
          throw new ConflictException('Idempotency key was used for a different billing selection');
        return invoiceProjection(existing);
      }
      const reminders = await validateReminderRefs(tx, actor, jobId, input.reminders);
      if (
        job.billingBasis === 'FIXED_PERIOD' &&
        (reminders.length > 1 || reminders.some((row) => row.coverage !== 'PERIOD'))
      )
        throw new BadRequestException('Fixed billing accepts exactly one period reminder');
      const { visits, amounts } = await this.describeCycle(tx, actor, job, input);
      if (reminders.length && visits.some((visit) => !reminders.some((row) => coversVisit(row, visit))))
        throw new BadRequestException('Selected visits are outside reminder coverage');
      if (
        job.billingBasis === 'FIXED_PERIOD' &&
        reminders.length &&
        (periodStart?.getTime() !== reminders[0].periodStart?.getTime() ||
          periodEnd?.getTime() !== reminders[0].periodEnd?.getTime())
      )
        throw new BadRequestException('Fixed-period selection must match reminder coverage exactly');
      if (input.previewToken) {
        const allVisits = (
          await tx.visit.findMany({ where: { companyId: actor.companyId, jobId }, include: { invoiceVisit: true } })
        ).filter(dated);
        if (
          input.previewToken !==
          this.token(
            job,
            amounts,
            reminders,
            visits.map((visit) => visit.id),
            periodStart,
            periodEnd,
            allVisits.filter((visit) => reminders.some((row) => coversVisit(row, visit))),
          )
        )
          throw new ConflictException('Invoice preview changed; preview again');
      }
      const { lineItems, ...totals } = amounts;
      await clientProperty(tx, actor.companyId, job.clientId, job.propertyId ?? undefined, actor);
      const invoice = await tx.invoice.create({
        data: {
          // The invoice starts with the company's client-view defaults.
          ...(await newInvoiceView(tx, actor.companyId)),
          companyId: actor.companyId,
          jobId,
          number: await nextNumber(tx, actor.companyId, 'invoice'),
          clientId: job.clientId,
          propertyId: job.propertyId,
          title: job.title,
          // The quote's salesperson stays visible on invoices for the job.
          salespersonId: job.salespersonId,
          // A percentage discount carries to every invoice for the job, applied to that invoice's subtotal.
          discountBps: job.discountBps,
          // The job's named tax carries over when the cycle is taxed at the job's rate.
          ...(totals.taxBps === job.taxBps
            ? { taxName: job.taxName, taxComponents: job.taxComponents ?? Prisma.DbNull }
            : {}),
          dueAt: input.dueAt,
          billingBasis: job.billingBasis,
          billingKey,
          billingFingerprint: fingerprint,
          periodStart,
          periodEnd,
          ...totals,
          lineItems: { create: lineItems },
          billedVisits: {
            create: visits.map((visit) => ({
              companyId: actor.companyId,
              visitId: visit.id,
              serviceDate: visit.startAt,
            })),
          },
        },
        include: invoiceInclude,
      });
      await transferToInvoice(tx, actor.companyId, invoice);
      await record(tx, actor, 'job.cycle_invoiced', 'job', jobId, {
        invoiceId: invoice.id,
        basis: job.billingBasis,
        visitIds: visits.map((visit) => visit.id),
        periodStart: periodStart?.toISOString() ?? null,
        periodEnd: periodEnd?.toISOString() ?? null,
      });
      await syncIndividualInvoice(tx, invoice.id);
      await applyQuoteDeposits(tx, actor, invoice.id);
      await resolveInvoicingReminders(
        tx,
        actor,
        invoice,
        reminders,
        visits.map((visit) => visit.id),
        true,
      );
      return invoiceProjection(
        await tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: invoiceInclude }),
      );
    });
  }

  private async describeCycle(
    tx: Tx,
    actor: Actor,
    job: Prisma.JobGetPayload<{ include: { lineItems: true } }>,
    input: z.infer<typeof cycleInput>,
  ) {
    const jobId = job.id;
    if (!job.recurringRule || job.billingBasis === 'MANUAL')
      throw new ConflictException('Choose recurring billing first');
    if (job.status === 'ARCHIVED') throw new ConflictException('Archived jobs cannot be invoiced');
    if (job.billingBasis === 'FIXED_PERIOD' && input.visitIds)
      throw new BadRequestException('Fixed billing requires an explicit period');
    const periodStart = input.periodStart ? new Date(input.periodStart) : null;
    const periodEnd = input.periodEnd ? new Date(input.periodEnd) : null;
    if (job.billingBasis === 'FIXED_PERIOD') {
      const prior = await fixedPeriodClaims(tx, actor.companyId, jobId);
      if (
        prior.some(
          (invoice) =>
            invoice.periodStart &&
            invoice.periodEnd &&
            periodsOverlap(periodStart!, periodEnd!, invoice.periodStart, invoice.periodEnd),
        )
      )
        throw new ConflictException('This fixed billing period overlaps an existing invoice, including drafts');
    }
    const visits = (
      await tx.visit.findMany({
        where: {
          jobId,
          companyId: actor.companyId,
          ...(input.visitIds
            ? { id: { in: input.visitIds } }
            : {
                startAt: { gte: periodStart!, lt: periodEnd! },
                status: 'COMPLETED',
                ...(job.billingBasis === 'PER_VISIT' ? { invoiceVisit: null } : {}),
              }),
        },
        include: {
          lineItems: { orderBy: { position: 'asc' } },
          invoiceVisit: true,
        },
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      })
    ).filter(dated);
    if (input.visitIds && visits.length !== input.visitIds.length)
      throw new BadRequestException('Every selected visit must belong to this job');
    if (job.billingBasis === 'PER_VISIT' && visits.length > 52)
      throw new BadRequestException('Select at most 52 completed visits per invoice');
    if (visits.some((visit) => visit.status !== 'COMPLETED'))
      throw new ConflictException('Only completed visits can be invoiced');
    if (visits.some((visit) => visit.invoiceVisit))
      throw new ConflictException('A selected visit is already reserved by an invoice');
    let amounts: ReturnType<typeof priceVisitCycle> | ReturnType<typeof calculateMoney>;
    try {
      amounts =
        job.billingBasis === 'PER_VISIT'
          ? priceVisitCycle(
              visits.map((visit) => ({
                id: visit.id,
                startAt: visit.startAt,
                taxBps: visit.taxBps,
                lineItems: priceLines(visit.lineItems),
              })),
              job.discountCents,
              job.discountBps,
            )
          : calculateMoney(priceLines(job.lineItems), job.taxBps, job.discountCents, job.discountBps);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    if (!amounts.lineItems.length) throw new BadRequestException('Add job prices before billing');
    return { periodStart, periodEnd, visits, amounts };
  }

  createOneOff(actor: Actor, jobId: string, body: unknown = {}) {
    office(actor);
    const input = parse(
      z
        .object({
          dueAt: date.optional(),
          reminders: reminderRefsInput.optional(),
          previewToken: z.string().length(64).optional(),
          idempotencyKey: z.string().min(8).max(150).optional(),
        })
        .strict()
        .refine(
          (value) => !value.reminders?.length || !!value.idempotencyKey,
          'Reminder invoicing requires idempotencyKey',
        ),
      body,
    );
    const fingerprint = previewFingerprint({ actorId: actor.id, jobId, input });
    return this.db.serial(async (tx) => {
      await lockBillingJobs(tx, actor.companyId, [jobId]);
      const old = input.idempotencyKey
        ? await tx.invoicingMutation.findUnique({
            where: { companyId_key: { companyId: actor.companyId, key: input.idempotencyKey } },
          })
        : null;
      if (old) {
        if (old.fingerprint !== fingerprint) throw new ConflictException('Retry key already used');
        return invoiceProjection(
          await tx.invoice.findUniqueOrThrow({
            where: { id: (old.result as Prisma.JsonObject).invoiceId as string },
            include: invoiceDocumentInclude,
          }),
        );
      }

      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: actor.companyId },
        include: {
          lineItems: { orderBy: { position: 'asc' } },
          invoices: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (!job) throw new NotFoundException();
      // A job with a payment schedule is billed one installment at a time.
      if (await tx.jobInstallment.count({ where: { jobId } }))
        throw new ConflictException(
          'This job is billed by its payment schedule; create its next installment from the job',
        );
      const existingInvoices = await tx.invoice.findMany({
        where: jobInvoiceWhere(actor.companyId, jobId),
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (job.recurringRule)
        throw new ConflictException('Choose completed visits or an explicit period through recurring billing');
      if (existingInvoices.length && input.reminders?.length)
        throw new ConflictException('One-off job already invoiced; new reminders cannot create a second charge');
      if (existingInvoices.length) {
        if (input.idempotencyKey)
          await tx.invoicingMutation.create({
            data: {
              companyId: actor.companyId,
              key: input.idempotencyKey,
              fingerprint,
              result: { invoiceId: existingInvoices[0].id },
            },
          });
        return invoiceProjection(
          await tx.invoice.findUniqueOrThrow({
            where: { id: existingInvoices[0].id },
            include: invoiceDocumentInclude,
          }),
        );
      }
      if (job.status === 'ARCHIVED') throw new ConflictException('Cannot invoice an archived job');
      if (!job.lineItems.length) throw new BadRequestException('Job needs line items');
      const reminders = await validateReminderRefs(tx, actor, jobId, input.reminders);
      if (reminders.some((row) => row.coverage !== 'JOB'))
        throw new BadRequestException('One-off invoice requires JOB reminder coverage');
      const amounts = calculateMoney(priceLines(job.lineItems), job.taxBps, job.discountCents, job.discountBps);
      if (input.previewToken && input.previewToken !== this.token(job, amounts, reminders, [], null, null))
        throw new ConflictException('Invoice preview changed; preview again');
      await clientProperty(tx, actor.companyId, job.clientId, job.propertyId ?? undefined, actor);
      const result = await tx.invoice.create({
        data: {
          // The invoice starts with the company's client-view defaults.
          ...(await newInvoiceView(tx, actor.companyId)),
          companyId: actor.companyId,
          number: await nextNumber(tx, actor.companyId, 'invoice'),
          jobId,
          billingKey: `single:${jobId}`,
          clientId: job.clientId,
          propertyId: job.propertyId,
          title: job.title,
          salespersonId: job.salespersonId,
          dueAt: input.dueAt,
          taxBps: job.taxBps,
          discountCents: amounts.discountCents,
          discountBps: job.discountBps,
          taxName: job.taxName,
          taxComponents: job.taxComponents ?? Prisma.DbNull,
          subtotalCents: job.subtotalCents,
          taxCents: job.taxCents,
          totalCents: job.totalCents,
          lineItems: {
            create: job.lineItems.map(
              ({ name, quantity, unitPriceCents, unitCostCents, taxable, totalCents, position }) => ({
                name,
                quantity,
                unitPriceCents,
                unitCostCents,
                taxable,
                totalCents,
                position,
              }),
            ),
          },
        },
        include: documentInclude,
      });
      await transferToInvoice(tx, actor.companyId, result);
      await record(tx, actor, 'job.invoiced', 'job', jobId, {
        invoiceId: result.id,
      });
      await syncIndividualInvoice(tx, result.id);
      await applyQuoteDeposits(tx, actor, result.id);
      await resolveInvoicingReminders(tx, actor, result, reminders, [], false);
      if (input.idempotencyKey)
        await tx.invoicingMutation.create({
          data: {
            companyId: actor.companyId,
            key: input.idempotencyKey,
            fingerprint,
            result: { invoiceId: result.id },
          },
        });
      return invoiceProjection(
        await tx.invoice.findUniqueOrThrow({ where: { id: result.id }, include: invoiceDocumentInclude }),
      );
    });
  }
}
