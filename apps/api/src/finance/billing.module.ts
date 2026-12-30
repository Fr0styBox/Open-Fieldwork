import { PaymentScheduleController } from './progress-invoicing';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { documentInclude, office } from '../common/access';
import { calculateMoney } from '../common/money';
import { PrismaService, record } from '../common/prisma';
import { lineSchema, parse } from '../common/validation';
import { BillingService } from './billing.service';
import { fixedPeriodClaims, jobInvoiceWhere, jobInvoices } from './billing-ledger';
import { RequirePermission } from '../common/permissions';
import { dated } from '../scheduling/visit-schedule';

const invoiceInclude = {
  ...documentInclude,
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

@ApiTags('Recurring billing')
@Controller()
class BillingController {
  constructor(
    private readonly db: PrismaService,
    private readonly billing: BillingService,
  ) {}

  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Patch('jobs/:id/billing')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['basis'],
      properties: {
        basis: { type: 'string', enum: ['PER_VISIT', 'FIXED_PERIOD'] },
      },
    },
  })
  async configure(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(z.object({ basis: z.enum(['PER_VISIT', 'FIXED_PERIOD']) }).strict(), body);
    return this.db.serial(async (tx) => {
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: req.actor.companyId },
      });
      if (!job) throw new NotFoundException('Job not found');
      if (!job.recurringRule)
        throw new ConflictException('Set up recurring visits before configuring recurring billing');
      if (
        job.billingBasis !== input.basis &&
        (await tx.invoice.count({ where: jobInvoiceWhere(req.actor.companyId, jobId) }))
      )
        throw new ConflictException('Billing basis is locked once an invoice has been created');
      if (job.status === 'ARCHIVED') throw new ConflictException('Archived jobs cannot change billing setup');
      if (
        input.basis === 'FIXED_PERIOD' &&
        (await tx.jobInvoicingPlan.findUnique({ where: { jobId } }))?.mode === 'AFTER_VISIT'
      )
        throw new ConflictException('Change the after-visit invoicing plan before choosing fixed-price billing');
      await tx.job.update({
        where: { id: jobId },
        data: { billingBasis: input.basis },
      });
      await record(tx, req.actor, 'job.billing_configured', 'job', jobId, {
        basis: input.basis,
        cadence: 'MANUAL',
      });
      return { basis: input.basis, cadence: 'MANUAL' };
    });
  }

  @Get('jobs/:id/billing')
  async overview(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    const job = await this.db.job.findFirst({
      where: { id: jobId, companyId: req.actor.companyId },
      include: {
        invoices: { include: invoiceInclude, orderBy: { createdAt: 'desc' } },
        visits: {
          where: { status: 'COMPLETED' },
          include: {
            lineItems: { orderBy: { position: 'asc' } },
            invoiceVisit: true,
          },
          orderBy: { startAt: 'asc' },
        },
      },
    });
    if (!job) throw new NotFoundException('Job not found');
    const fixedPeriods = await fixedPeriodClaims(this.db, req.actor.companyId, jobId);
    const invoices = await jobInvoices(this.db, req.actor.companyId, jobId);
    return {
      basis: job.billingBasis,
      cadence: 'MANUAL',
      invoices,
      billedPeriods: fixedPeriods.map((invoice) => ({
        invoiceId: invoice.invoiceId,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
      })),
      completedUnbilledVisits: job.visits
        .filter(dated)
        .filter(
          (visit) =>
            !visit.invoiceVisit &&
            !fixedPeriods.some(
              (invoice) => visit.startAt >= invoice.periodStart! && visit.startAt < invoice.periodEnd!,
            ),
        )
        .map((visit) => ({
          id: visit.id,
          startAt: visit.startAt,
          endAt: visit.endAt,
          status: visit.status,
          pricingCustomized: visit.pricingCustomized,
          ...calculateMoney(priceLines(visit.lineItems), visit.taxBps, 0),
        })),
    };
  }

  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post('jobs/:id/billing-invoices')
  @ApiOperation({
    summary: 'Create a recurring invoice from completed visits or an explicit fixed period',
    description:
      'Manual cadence. Visit ranges use scheduled startAt in [periodStart,periodEnd). PER_VISIT bills each snapshot and applies the job discount once to the invoice. FIXED_PERIOD bills the job price once independently of completed-visit count. Each visit is reserved once; fixed periods cannot overlap. No automatic delivery or card charge.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['idempotencyKey'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 100 },
        visitIds: {
          type: 'array',
          minItems: 1,
          maxItems: 52,
          items: { type: 'string' },
        },
        periodStart: { type: 'string', format: 'date-time' },
        periodEnd: { type: 'string', format: 'date-time' },
        dueAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  create(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    return this.billing.createCycle(req.actor, jobId, body);
  }

  @Get('visits/:id/pricing')
  async pricing(@Req() req: AuthRequest, @Param('id') visitId: string) {
    office(req.actor);
    const visit = await this.db.visit.findFirst({
      where: { id: visitId, companyId: req.actor.companyId },
      select: {
        id: true,
        taxBps: true,
        pricingCapturedAt: true,
        pricingCustomized: true,
        lineItems: { orderBy: { position: 'asc' } },
      },
    });
    if (!visit) throw new NotFoundException('Visit not found');
    return visit;
  }

  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Patch('visits/:id/pricing')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['lineItems'],
      properties: {
        lineItems: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: { $ref: '#/components/schemas/LineItemInput' },
        },
        taxBps: { type: 'integer', minimum: 0, maximum: 10000 },
      },
    },
  })
  updatePricing(@Req() req: AuthRequest, @Param('id') visitId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({
          lineItems: z.array(lineSchema).min(1).max(200),
          taxBps: z.number().int().min(0).max(10000).optional(),
          // Also price the job's later scheduled, unbilled visits this way.
          applyToFuture: z.boolean().optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const visit = await tx.visit.findFirst({
        where: { id: visitId, companyId: req.actor.companyId },
        include: { job: true, invoiceVisit: true },
      });
      if (!visit) throw new NotFoundException('Visit not found');
      if (!visit.job.recurringRule)
        throw new ConflictException('Visit price overrides are supported for recurring jobs');
      if (['COMPLETED', 'CANCELLED'].includes(visit.status) || visit.invoiceVisit)
        throw new ConflictException('Completed, cancelled or billed visit prices are immutable');
      let priced: ReturnType<typeof calculateMoney>;
      try {
        priced = calculateMoney(input.lineItems, input.taxBps ?? visit.taxBps, 0);
      } catch (error) {
        throw new BadRequestException((error as Error).message);
      }
      const result = await tx.visit.update({
        where: { id: visitId },
        data: {
          taxBps: priced.taxBps,
          pricingCustomized: true,
          pricingCapturedAt: new Date(),
          lineItems: { deleteMany: {}, create: priced.lineItems },
        },
        select: {
          id: true,
          taxBps: true,
          pricingCapturedAt: true,
          pricingCustomized: true,
          lineItems: { orderBy: { position: 'asc' } },
        },
      });
      await record(tx, req.actor, 'visit.pricing_updated', 'visit', visitId);
      if (!input.applyToFuture) return result;
      if (!visit.startAt) throw new ConflictException('Schedule this visit before updating future visits');
      const later = await tx.visit.findMany({
        where: {
          companyId: req.actor.companyId,
          jobId: visit.jobId,
          id: { not: visitId },
          status: 'SCHEDULED',
          invoiceVisit: null,
          startAt: { gt: visit.startAt },
        },
        select: { id: true },
      });
      for (const { id: laterId } of later) {
        await tx.visit.update({
          where: { id: laterId },
          data: {
            taxBps: priced.taxBps,
            pricingCustomized: true,
            pricingCapturedAt: new Date(),
            lineItems: { deleteMany: {}, create: priced.lineItems },
          },
        });
        await record(tx, req.actor, 'visit.pricing_updated', 'visit', laterId, { appliedFrom: visitId });
      }
      return { ...result, updatedFuture: later.length };
    });
  }
}
@Module({
  controllers: [BillingController, PaymentScheduleController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
