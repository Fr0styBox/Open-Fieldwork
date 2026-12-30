import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { companyTimeZone } from '../crm/request-status';
import { localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * One annual revenue goal per calendar year (company time zone), above zero, set by administrators for the current or
 * next year only; users with reports see progress. Revenue is the value of sent invoices after discounts and before
 * tax, paid or not (drafts and voided invoices do not count), by issue date.
 */
export const maxGoalCents = 2_000_000_000;
export const goalYears = (now: Date, timeZone: string) => {
  const current = Number(localDate(now, timeZone).slice(0, 4));
  return { current, next: current + 1 };
};
export const goalTargets = (amountCents: number) => ({
  monthlyTargetCents: Math.round(amountCents / 12),
  weeklyTargetCents: Math.round(amountCents / 52),
});
/** Progress in basis points (10000 = 100%), not capped: revenue can pass the goal. */
export const goalProgressBps = (revenueCents: number, amountCents: number) =>
  Math.floor((revenueCents * 10000) / amountCents);

/** Invoice revenue by local issue month: subtotal minus discount, before tax. */
export function monthlyRevenue(
  invoices: { issuedAt: Date; subtotalCents: number; discountCents: number }[],
  timeZone: string,
) {
  const months = Array.from({ length: 12 }, (_, index) => ({ month: index + 1, revenueCents: 0, cumulativeCents: 0 }));
  for (const invoice of invoices)
    months[Number(localDate(invoice.issuedAt, timeZone).slice(5, 7)) - 1].revenueCents +=
      invoice.subtotalCents - invoice.discountCents;
  let total = 0;
  for (const month of months) {
    total += month.revenueCents;
    month.cumulativeCents = total;
  }
  return months;
}

async function yearRevenue(tx: Tx, companyId: string, year: number, timeZone: string) {
  const invoices = await tx.invoice.findMany({
    where: {
      companyId,
      status: { notIn: ['DRAFT', 'VOID'] },
      issuedAt: { gte: localMidnight(`${year}-01-01`, timeZone), lt: localMidnight(`${year + 1}-01-01`, timeZone) },
    },
    select: { issuedAt: true, subtotalCents: true, discountCents: true },
  });
  return monthlyRevenue(
    invoices.map((invoice) => ({ ...invoice, issuedAt: invoice.issuedAt! })),
    timeZone,
  );
}

const yearParam = z.coerce.number().int().min(2000).max(2200);
const goalInput = z.object({ amountCents: z.number().int().positive().max(maxGoalCents) }).strict();

@ApiTags('Revenue goals')
@Controller('revenue-goals')
export class RevenueGoalsController {
  constructor(private readonly db: PrismaService) {}

  /** The year's goal and progress, with the previous year's revenue to guide a new goal. */
  @RequirePermission({ switch: 'reports' })
  @Get()
  overview(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const timeZone = await companyTimeZone(tx, req.actor.companyId),
        years = goalYears(new Date(), timeZone);
      const { year = years.current } = parse(z.object({ year: yearParam.optional() }).strict(), query ?? {});
      const [goal, months, previous] = await Promise.all([
        tx.revenueGoal.findUnique({ where: { companyId_year: { companyId: req.actor.companyId, year } } }),
        yearRevenue(tx, req.actor.companyId, year, timeZone),
        yearRevenue(tx, req.actor.companyId, year - 1, timeZone),
      ]);
      const revenueCents = months[11].cumulativeCents;
      return {
        year,
        years,
        timeZone,
        goal: goal ? { amountCents: goal.amountCents, updatedAt: goal.updatedAt } : null,
        revenueCents,
        previousYearRevenueCents: previous[11].cumulativeCents,
        progressBps: goal ? goalProgressBps(revenueCents, goal.amountCents) : null,
        ...(goal ? goalTargets(goal.amountCents) : { monthlyTargetCents: null, weeklyTargetCents: null }),
        months,
        canManage: req.actor.role === 'ADMIN' && (year === years.current || year === years.next),
      };
    });
  }

  /** Administrators set or change the goal for the current or next year. */
  @Put(':year') set(@Req() req: AuthRequest, @Param('year') rawYear: string, @Body() body: unknown) {
    admin(req.actor);
    const year = parse(yearParam, rawYear),
      input = parse(goalInput, body);
    return this.db.serial(async (tx) => {
      await assertManageable(tx, req.actor.companyId, year);
      const before = await tx.revenueGoal.findUnique({
        where: { companyId_year: { companyId: req.actor.companyId, year } },
      });
      const goal = await tx.revenueGoal.upsert({
        where: { companyId_year: { companyId: req.actor.companyId, year } },
        create: { companyId: req.actor.companyId, year, amountCents: input.amountCents, createdById: req.actor.id },
        update: { amountCents: input.amountCents, updatedById: req.actor.id },
      });
      await record(tx, req.actor, 'revenue_goal.set', 'company', req.actor.companyId, {
        year,
        before: before?.amountCents ?? null,
        after: goal.amountCents,
      });
      return { year, amountCents: goal.amountCents, ...goalTargets(goal.amountCents) };
    });
  }

  @Delete(':year') remove(@Req() req: AuthRequest, @Param('year') rawYear: string) {
    admin(req.actor);
    const year = parse(yearParam, rawYear);
    return this.db.serial(async (tx) => {
      await assertManageable(tx, req.actor.companyId, year);
      const goal = await tx.revenueGoal.findUnique({
        where: { companyId_year: { companyId: req.actor.companyId, year } },
      });
      if (!goal) throw new NotFoundException('There is no revenue goal for this year');
      await tx.revenueGoal.delete({ where: { id: goal.id } });
      await record(tx, req.actor, 'revenue_goal.removed', 'company', req.actor.companyId, {
        year,
        amountCents: goal.amountCents,
      });
      return { year, removed: true };
    });
  }
}

/** Goals are set for the current and next year, never retroactively. */
async function assertManageable(tx: Tx, companyId: string, year: number) {
  const years = goalYears(new Date(), await companyTimeZone(tx, companyId));
  if (year !== years.current && year !== years.next)
    throw new BadRequestException(`Revenue goals can be set for ${years.current} and ${years.next} only`);
}
