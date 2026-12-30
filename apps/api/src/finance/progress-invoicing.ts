import { newInvoiceView } from '../operations/document-settings';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { Actor, nextNumber, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { date, parse } from '../common/validation';
import { transferToInvoice } from '../operations/custom-fields';
import { resolveInvoicingReminders } from '../invoicing/invoicing-billing';
import { invoiceDocumentInclude, invoiceProjection, jobInvoiceWhere, lockBillingJobs } from './billing-ledger';
import { applyQuoteDeposits } from './deposits';

type Tx = Prisma.TransactionClient;

import {
  activeCharge,
  installmentShare,
  lineDues,
  loadJob,
  plannedTotal,
  scheduleInput,
  scheduleProblems,
  scheduleView,
} from './progress-policy';

const generateInput = z.object({ dueAt: date.optional() }).strict();

@ApiTags('Progress invoicing')
@Controller('jobs/:id/payment-schedule')
export class PaymentScheduleController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ area: 'jobs', level: 'VIEW' }, { switch: 'showPricing' })
  @Get()
  async get(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    return scheduleView(await loadJob(this.db, req.actor.companyId, jobId));
  }

  /**
   * Sets or changes the schedule. Invoiced installments stay first and unchanged; the rest are replaced. Schedules
   * are for one-off jobs, set before the job is billed as a whole.
   */
  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Put()
  save(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(scheduleInput, body);
    return this.db.serial(async (tx) => {
      await lockBillingJobs(tx, req.actor.companyId, [jobId]);
      const job = await loadJob(tx, req.actor.companyId, jobId);
      if (job.recurringRule)
        throw new ConflictException('Recurring jobs are billed per visit or period, not by a payment schedule');
      if (job.status !== 'ACTIVE')
        throw new ConflictException('Only active jobs can have their payment schedule changed');
      const fixed = job.installments.filter((row) => row.charges.length);
      const invoiced = fixed.filter((row) => activeCharge(row));
      if (!job.installments.length && (await tx.invoice.count({ where: jobInvoiceWhere(req.actor.companyId, jobId) })))
        throw new ConflictException(
          'This job already has an invoice for the whole job; void it before setting up a payment schedule',
        );
      if (invoiced.length && input.kind !== invoiced[0].kind)
        throw new ConflictException('An invoiced schedule keeps its kind (percentages or amounts)');
      // An installment that has (or had) an invoice keeps its place; an invoiced one also keeps its amount and description.
      for (const row of fixed) {
        const sent = input.installments[row.position - 1];
        const locked = !!activeCharge(row);
        if (!sent || sent.id !== row.id)
          throw new ConflictException(
            locked
              ? `“${row.description}” has an invoice; it stays in place as installment ${row.position}`
              : `“${row.description}” had an invoice that was voided; it stays in place as installment ${row.position} (you can change it)`,
          );
        if (locked && (sent.value !== row.value || sent.description !== row.description))
          throw new ConflictException(`“${row.description}” has an invoice; its amount and description cannot change`);
      }
      if (invoiced.length >= input.installments.length)
        throw new ConflictException('Keep at least one installment to invoice');
      for (const sent of input.installments)
        if (sent.id && !fixed.some((row) => row.id === sent.id) && !job.installments.some((row) => row.id === sent.id))
          throw new BadRequestException('An installment does not belong to this job');
      // A fixed schedule adds up to the job total, counting invoiced installments at what they billed.
      const counted = {
        ...input,
        installments: input.installments.map((sent) => {
          const row = invoiced.find((item) => item.id === sent.id);
          return row ? { ...sent, value: activeCharge(row)!.totalCents } : sent;
        }),
      };
      const problems = scheduleProblems(input.kind === 'FIXED' ? counted : input, job.totalCents);
      if (problems.length) throw new BadRequestException(problems[0]);
      // Replace the rest: the free positions are rewritten, so unique positions never collide.
      await tx.jobInstallment.deleteMany({ where: { jobId, charges: { none: {} } } });
      for (const [index, sent] of input.installments.entries()) {
        const data = { position: index + 1, description: sent.description, kind: input.kind, value: sent.value };
        const row = fixed.find((item) => item.id === sent.id);
        if (row) {
          if (!activeCharge(row)) await tx.jobInstallment.update({ where: { id: row.id }, data });
        } else await tx.jobInstallment.create({ data: { companyId: req.actor.companyId, jobId, ...data } });
      }
      await record(
        tx,
        req.actor,
        job.installments.length ? 'job.payment_schedule_updated' : 'job.payment_schedule_set',
        'job',
        jobId,
        { kind: input.kind, installments: input.installments.map((sent) => [sent.description, sent.value]) },
      );
      return scheduleView(await loadJob(tx, req.actor.companyId, jobId));
    });
  }

  /** Removes a schedule that has not invoiced anything; the job is then billed as a whole again. */
  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Delete()
  remove(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const job = await loadJob(tx, req.actor.companyId, jobId);
      if (!job.installments.length) throw new NotFoundException('This job has no payment schedule');
      if (job.installments.some((row) => row.charges.length))
        throw new ConflictException(
          'A schedule that has invoiced an installment stays; change its remaining installments instead',
        );
      await tx.jobInstallment.deleteMany({ where: { jobId } });
      await record(tx, req.actor, 'job.payment_schedule_removed', 'job', jobId, {
        installments: job.installments.length,
      });
      return scheduleView(await loadJob(tx, req.actor.companyId, jobId));
    });
  }

  /** "Generate": a draft progress invoice for the next installment, with the scheduled amount locked. */
  @RequirePermission({ area: 'invoices', level: 'EDIT' }, { switch: 'showPricing' })
  @Post(':installmentId/invoice')
  invoice(
    @Req() req: AuthRequest,
    @Param('id') jobId: string,
    @Param('installmentId') installmentId: string,
    @Body() body: unknown,
  ) {
    office(req.actor);
    const input = parse(generateInput, body ?? {});
    return this.db.serial((tx) => createInstallmentInvoice(tx, req.actor, jobId, installmentId, input.dueAt));
  }
}

export async function createInstallmentInvoice(
  tx: Tx,
  actor: Actor,
  jobId: string,
  installmentId: string,
  dueAt?: string | Date,
) {
  await lockBillingJobs(tx, actor.companyId, [jobId]);
  const job = await loadJob(tx, actor.companyId, jobId);
  const index = job.installments.findIndex((row) => row.id === installmentId);
  if (index < 0) throw new NotFoundException('Installment not found');
  const installment = job.installments[index];
  const existing = activeCharge(installment);
  // Idempotent: the installment's invoice is returned again.
  if (existing)
    return invoiceProjection(
      await tx.invoice.findUniqueOrThrow({ where: { id: existing.invoiceId }, include: invoiceDocumentInclude }),
    );
  if (job.status === 'ARCHIVED') throw new ConflictException('Cannot invoice an archived job');
  if (job.recurringRule) throw new ConflictException('Recurring jobs are billed per visit or period');
  const earlier = job.installments.slice(0, index).find((row) => !activeCharge(row));
  if (earlier)
    throw new ConflictException(
      `Create the invoice for “${earlier.description}” first; installments are invoiced in order`,
    );
  if (!job.lineItems.length) throw new BadRequestException('Job needs line items');
  const billed = job.installments.map(activeCharge).filter((charge): charge is NonNullable<typeof charge> => !!charge);
  const remaining = {
    subtotalCents: job.subtotalCents - billed.reduce((sum, charge) => sum + charge.subtotalCents, 0),
    discountCents: job.discountCents - billed.reduce((sum, charge) => sum + charge.discountCents, 0),
    taxCents: job.taxCents - billed.reduce((sum, charge) => sum + charge.taxCents, 0),
    totalCents: job.totalCents - billed.reduce((sum, charge) => sum + charge.totalCents, 0),
  };
  const others = job.installments.filter((row, position) => position !== index && !activeCharge(row)).length;
  const last = others === 0;
  const laterCount = others;
  const target = last ? remaining.totalCents : plannedTotal(installment.kind, installment.value, job.totalCents);
  // Every later installment keeps at least one cent to bill.
  if (!last && target > remaining.totalCents - laterCount)
    throw new ConflictException(
      `“${installment.description}” is more than the job has left to bill; adjust the schedule`,
    );
  if (remaining.subtotalCents < 0 || remaining.discountCents < 0 || remaining.taxCents < 0)
    throw new ConflictException(
      'The job total is below what its progress invoices already bill; adjust the job or the schedule',
    );
  const share = installmentShare(remaining, target, last);
  if (!share)
    throw new ConflictException(
      last
        ? 'Nothing remains to bill on this job'
        : `“${installment.description}” cannot be split exactly; adjust the schedule`,
    );
  const dues = lineDues(job.lineItems, share.subtotalCents);
  const invoice = await tx.invoice.create({
    data: {
      // The invoice starts with the company's client-view defaults.
      ...(await newInvoiceView(tx, actor.companyId)),
      companyId: actor.companyId,
      number: await nextNumber(tx, actor.companyId, 'invoice'),
      jobId,
      billingKey: `installment:${installment.id}`,
      pricingMode: 'PROGRESS',
      clientId: job.clientId,
      propertyId: job.propertyId,
      salespersonId: job.salespersonId,
      dueAt,
      // The installment number is part of the subject.
      title: `${job.title} · ${installment.description} (${index + 1} of ${job.installments.length})`.slice(0, 500),
      taxBps: job.taxBps,
      taxName: job.taxName,
      taxComponents: job.taxComponents ?? Prisma.DbNull,
      discountBps: null,
      ...share,
      lineItems: {
        create: job.lineItems.map((line, position) => ({
          name: line.name,
          quantity: line.quantity,
          unitPriceCents: line.unitPriceCents,
          unitCostCents: line.unitCostCents,
          taxable: line.taxable,
          totalCents: line.totalCents,
          position,
          dueCents: dues[position],
        })),
      },
    },
  });
  const property = job.propertyId
    ? await tx.property.findUnique({
        where: { id: job.propertyId },
        select: { name: true, address: true, city: true, postalCode: true },
      })
    : null;
  const membership = await tx.invoiceJob.create({
    data: {
      companyId: actor.companyId,
      clientId: job.clientId,
      invoiceId: invoice.id,
      jobId,
      propertyId: job.propertyId,
      jobNumber: job.number,
      serviceAddress: property
        ? { name: property.name, address: property.address, city: property.city, postalCode: property.postalCode }
        : Prisma.DbNull,
      snapshotOrigin: 'CREATION',
      ...share,
    },
  });
  const charge = await tx.invoiceCharge.create({
    data: {
      companyId: actor.companyId,
      invoiceId: invoice.id,
      jobId,
      invoiceJobId: membership.id,
      kind: 'INSTALLMENT',
      claimKey: `installment:${installment.id}`,
      installmentId: installment.id,
      taxBps: job.taxBps,
      ...share,
    },
  });
  await tx.invoiceLineItem.updateMany({ where: { invoiceId: invoice.id }, data: { chargeId: charge.id } });
  await transferToInvoice(tx, actor.companyId, invoice);
  await record(tx, actor, 'job.installment_invoiced', 'job', jobId, {
    invoiceId: invoice.id,
    installmentId: installment.id,
    position: installment.position,
    of: job.installments.length,
    totalCents: share.totalCents,
  });
  await applyQuoteDeposits(tx, actor, invoice.id);
  // The job no longer needs invoicing once its last installment is billed; until then its open reminders stay.
  if (last) await resolveInvoicingReminders(tx, actor, invoice, [], [], false);
  return invoiceProjection(
    await tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: invoiceDocumentInclude }),
  );
}
