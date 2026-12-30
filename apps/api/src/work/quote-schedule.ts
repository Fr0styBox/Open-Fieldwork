import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Put,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { Actor, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { requiredDepositCents } from '../finance/deposit-policy';
import {
  installmentKinds,
  maxInstallments,
  quoteScheduleView,
  scheduleAmounts,
  scheduleProblems,
} from '../finance/progress-policy';
import { activeVersion, supersedeAcceptance } from './quote-versions';

type Tx = Prisma.TransactionClient;

/**
 * A payment schedule on the quote. It is one of the terms the client accepts, its first installment can be the
 * required deposit, and converting the quote copies it to the job, where each installment becomes a progress invoice.
 */
export const quoteScheduleInput = z
  .object({
    kind: z.enum(installmentKinds),
    installments: z
      .array(z.object({ description: z.string().trim().min(1).max(200), value: z.number().int().positive() }).strict())
      .min(2)
      .max(maxInstallments),
    firstIsDeposit: z.boolean().default(false),
    acknowledgeApprovalChange: z.boolean().optional(),
  })
  .strict();
const removeInput = z.object({ acknowledgeApprovalChange: z.boolean().optional() }).strict();

const editableStatuses = ['DRAFT', 'CHANGES_REQUESTED', 'APPROVED'];
const scheduleSelect = {
  id: true,
  status: true,
  totalCents: true,
  depositKind: true,
  depositValue: true,
  scheduleDeposit: true,
  installments: { orderBy: { position: 'asc' as const } },
} as const;

async function loadQuote(tx: Tx | PrismaService, companyId: string, quoteId: string) {
  const quote = await tx.quote.findFirst({ where: { id: quoteId, companyId }, select: scheduleSelect });
  if (!quote) throw new NotFoundException('Quote not found');
  return quote;
}

/** Changing an approved quote's accepted terms removes the client's approval, which staff acknowledge. */
async function approvalChange(tx: Tx, actor: Actor, quote: { id: string; status: string }, acknowledged?: boolean) {
  if (quote.status !== 'APPROVED' || !(await activeVersion(tx, quote.id))) return null;
  if (!acknowledged)
    throw new ConflictException("Editing the accepted terms removes the client's approval. Confirm to continue.");
  return supersedeAcceptance(tx, actor, quote.id);
}

@ApiTags('Quotes')
@Controller('quotes/:id/payment-schedule')
export class QuoteScheduleController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ area: 'quotes', level: 'VIEW' }, { switch: 'showPricing' })
  @Get()
  async get(@Req() req: AuthRequest, @Param('id') quoteId: string) {
    office(req.actor);
    return quoteScheduleView(await loadQuote(this.db, req.actor.companyId, quoteId));
  }

  /** Sets or replaces the schedule; it must add up to 100% or to the quote total (with the client's current choices). */
  @RequirePermission({ area: 'quotes', level: 'EDIT' }, { switch: 'showPricing' })
  @Put()
  save(@Req() req: AuthRequest, @Param('id') quoteId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(quoteScheduleInput, body);
    return this.db.serial(async (tx) => {
      const quote = await loadQuote(tx, req.actor.companyId, quoteId);
      if (!editableStatuses.includes(quote.status))
        throw new ConflictException(
          'Only draft, changes-requested or approved quotes can change their payment schedule',
        );
      const problems = scheduleProblems(
        { kind: input.kind, installments: input.installments },
        quote.totalCents,
        'quote',
      );
      if (problems.length) throw new BadRequestException(problems[0]);
      const first = input.installments[0];
      // The first installment can be the required deposit; the deposit then is exactly that installment.
      const deposit = input.firstIsDeposit
        ? {
            depositKind: input.kind,
            depositValue: first.value,
            depositCents: requiredDepositCents(input.kind, first.value, quote.totalCents),
          }
        : {};
      const same =
        quote.installments.length === input.installments.length &&
        quote.installments.every(
          (row, index) =>
            row.kind === input.kind &&
            row.value === input.installments[index].value &&
            row.description === input.installments[index].description,
        ) &&
        quote.scheduleDeposit === input.firstIsDeposit &&
        (!input.firstIsDeposit || (quote.depositKind === input.kind && quote.depositValue === first.value));
      if (same) return quoteScheduleView(quote);
      const superseded = await approvalChange(tx, req.actor, quote, input.acknowledgeApprovalChange);
      await tx.quoteInstallment.deleteMany({ where: { quoteId } });
      await tx.quoteInstallment.createMany({
        data: input.installments.map((row, index) => ({
          companyId: req.actor.companyId,
          quoteId,
          position: index + 1,
          description: row.description,
          kind: input.kind,
          value: row.value,
        })),
      });
      await tx.quote.update({ where: { id: quoteId }, data: { scheduleDeposit: input.firstIsDeposit, ...deposit } });
      await record(
        tx,
        req.actor,
        quote.installments.length ? 'quote.payment_schedule_updated' : 'quote.payment_schedule_set',
        'quote',
        quoteId,
        {
          kind: input.kind,
          installments: input.installments.map((row) => [row.description, row.value]),
          firstIsDeposit: input.firstIsDeposit,
          ...(superseded ? { supersededVersion: superseded.version } : {}),
        },
      );
      return quoteScheduleView(await loadQuote(tx, req.actor.companyId, quoteId));
    });
  }

  /** Removes the schedule; a deposit that was its first installment stays as the quote's required deposit. */
  @RequirePermission({ area: 'quotes', level: 'EDIT' }, { switch: 'showPricing' })
  @Delete()
  remove(@Req() req: AuthRequest, @Param('id') quoteId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(removeInput, body ?? {});
    return this.db.serial(async (tx) => {
      const quote = await loadQuote(tx, req.actor.companyId, quoteId);
      if (!quote.installments.length) throw new NotFoundException('This quote has no payment schedule');
      if (!editableStatuses.includes(quote.status))
        throw new ConflictException(
          'Only draft, changes-requested or approved quotes can change their payment schedule',
        );
      const superseded = await approvalChange(tx, req.actor, quote, input.acknowledgeApprovalChange);
      await tx.quoteInstallment.deleteMany({ where: { quoteId } });
      if (quote.scheduleDeposit) await tx.quote.update({ where: { id: quoteId }, data: { scheduleDeposit: false } });
      await record(tx, req.actor, 'quote.payment_schedule_removed', 'quote', quoteId, {
        installments: quote.installments.length,
        ...(superseded ? { supersededVersion: superseded.version } : {}),
      });
      return quoteScheduleView(await loadQuote(tx, req.actor.companyId, quoteId));
    });
  }
}

/** Conversion: the quote's schedule becomes the job's; a fixed schedule's last installment is the rest of the job total. */
export async function copyScheduleToJob(
  tx: Tx,
  actor: Actor,
  quoteId: string,
  job: { id: string; totalCents: number },
) {
  const rows = await tx.quoteInstallment.findMany({ where: { quoteId }, orderBy: { position: 'asc' } });
  if (!rows.length) return;
  const amounts = scheduleAmounts(rows, job.totalCents);
  if (amounts.some((amount) => amount <= 0))
    throw new ConflictException(
      "The quote's payment schedule no longer fits its total; adjust the schedule before creating the job",
    );
  await tx.jobInstallment.createMany({
    data: rows.map((row, index) => ({
      companyId: actor.companyId,
      jobId: job.id,
      position: row.position,
      description: row.description,
      kind: row.kind,
      value: row.kind === 'FIXED' && index === rows.length - 1 ? amounts[index] : row.value,
    })),
  });
  await record(tx, actor, 'job.payment_schedule_set', 'job', job.id, {
    fromQuoteId: quoteId,
    kind: rows[0].kind,
    installments: rows.map((row) => [row.description, row.value]),
  });
}

/** The new draft quote gets the same schedule. */
export async function copyScheduleToQuote(tx: Tx, companyId: string, sourceId: string, quoteId: string) {
  const rows = await tx.quoteInstallment.findMany({ where: { quoteId: sourceId }, orderBy: { position: 'asc' } });
  if (rows.length)
    await tx.quoteInstallment.createMany({
      data: rows.map(({ position, description, kind, value }) => ({
        companyId,
        quoteId,
        position,
        description,
        kind,
        value,
      })),
    });
}
