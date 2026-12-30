import { Controller, Get, NotFoundException, Param, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService } from '../common/prisma';
import { jobCosting } from './job-costing';
import { profitAlertView } from './profit-alerts-policy';

const lineSelect = { quantity: true, unitPriceCents: true, unitCostCents: true, totalCents: true } as const;

/** The job's profit bar, for staff with job costing (internal; never shown to clients). */
@ApiTags('Job costing')
@Controller('jobs/:id/costing')
export class JobCostingController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ area: 'jobs', level: 'VIEW' }, { switch: 'jobCosting' })
  @Get()
  async get(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    const job = await this.db.job.findFirst({
      where: { id: jobId, companyId: req.actor.companyId },
      select: {
        status: true,
        recurringRule: true,
        billingBasis: true,
        discountCents: true,
        lineItems: { select: lineSelect },
        visits: { select: { startAt: true, status: true, lineItems: { select: lineSelect } } },
        timeEntries: {
          where: { deletedAt: null, payable: true },
          select: { startedAt: true, endedAt: true, durationSeconds: true, hourlyCostCents: true },
        },
        expenses: { where: { deletedAt: null }, select: { amountCents: true, expenseDate: true } },
        // Reminders that were cancelled were never scheduled to be invoiced.
        invoicingReminders: { where: { state: { not: 'CANCELED' } }, select: { dueDate: true } },
        company: { select: { timeZone: true, profitAlertBps: true } },
      },
    });
    if (!job) throw new NotFoundException('Job not found');
    const costing = jobCosting(job, new Date(), job.company.timeZone);
    // one-off jobs show how they compare with the company profit alert, from the live margin.
    return {
      ...costing,
      profitAlert: profitAlertView(!!job.recurringRule, costing.marginBps, job.company.profitAlertBps),
    };
  }
}
