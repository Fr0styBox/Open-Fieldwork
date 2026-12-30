import { Body, Controller, Get, Injectable, Logger, Module, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { OutboxEvent, Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { localDate } from '../time/time-policy';
import { jobCosting } from './job-costing';
import { DIGEST_HOUR, digestDue, digestText, flagChanges } from './profit-alerts-policy';

type Tx = Prisma.TransactionClient;
const lineSelect = { quantity: true, unitPriceCents: true, unitCostCents: true, totalCents: true } as const;
/** What a one-off job's margin needs: its whole life, so no visit or reminder window. */
const oneOffCostingSelect = {
  id: true,
  number: true,
  status: true,
  recurringRule: true,
  billingBasis: true,
  discountCents: true,
  client: { select: { name: true } },
  lineItems: { select: lineSelect },
  timeEntries: {
    where: { deletedAt: null, payable: true },
    select: { startedAt: true, endedAt: true, durationSeconds: true, hourlyCostCents: true },
  },
  expenses: { where: { deletedAt: null }, select: { amountCents: true, expenseDate: true } },
} as const;

const settingInput = z.object({ thresholdBps: z.number().int().min(1).max(10000).nullable() }).strict();
const digestPayload = z.object({
  jobIds: z.array(z.string().min(1).max(100)).min(1).max(5000),
  thresholdBps: z.number().int().min(1).max(10000),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const sweepMs = () => Number(process.env.PROFIT_ALERT_SWEEP_MS ?? 300_000);
// The digest goes out from 08:00 local time (DIGEST_HOUR); the integration environment moves it.
const digestHour = () =>
  process.env.PROFIT_DIGEST_HOUR === undefined ? DIGEST_HOUR : Number(process.env.PROFIT_DIGEST_HOUR);
const localHour = (now: Date, timeZone: string) =>
  Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
const webOrigin = () => (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].replace(/\/$/, '');

/**
 * Evaluates every one-off job with a price against the company's alert, active and closed alike. A job newly below
 * gets a flag and, from the automatic check, one activity notice ("A job dropped below your minimum profit
 * threshold"); while it stays below nothing more is announced; when it recovers the flag is removed, so a later drop
 * is announced again. Changing the alert re-evaluates quietly (no notice per job).
 */
export async function evaluateProfitAlerts(tx: Tx, companyId: string, now: Date, options: { announce: boolean }) {
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { timeZone: true, profitAlertBps: true },
  });
  const jobs = await tx.job.findMany({ where: { companyId, recurringRule: null }, select: oneOffCostingSelect });
  const flagged = new Set(
    (await tx.jobProfitFlag.findMany({ where: { companyId }, select: { jobId: true } })).map((flag) => flag.jobId),
  );
  const evaluated = jobs.map((job) => ({
    jobId: job.id,
    marginBps: jobCosting({ ...job, visits: [], invoicingReminders: [] }, now, company.timeZone).marginBps,
  }));
  const { raise, keep, clear } = flagChanges(evaluated, flagged, company.profitAlertBps, true);
  const thresholdBps = company.profitAlertBps;
  if (clear.length) await tx.jobProfitFlag.deleteMany({ where: { companyId, jobId: { in: clear } } });
  // A flag that stays keeps when it was raised, and records the latest margin and alert.
  for (const { jobId, marginBps } of keep)
    await tx.jobProfitFlag.updateMany({
      where: { companyId, jobId },
      data: { marginBps, thresholdBps: thresholdBps! },
    });
  for (const { jobId, marginBps } of raise) {
    await tx.jobProfitFlag.create({
      data: { companyId, jobId, marginBps, thresholdBps: thresholdBps!, flaggedAt: now },
    });
    const job = jobs.find((row) => row.id === jobId)!;
    if (options.announce)
      await tx.auditLog.create({
        data: {
          companyId,
          actorId: null,
          action: 'job.profit_alert',
          entityType: 'job',
          entityId: jobId,
          metadata: { jobNumber: job.number, clientName: job.client.name, marginBps, thresholdBps },
        },
      });
  }
  return { raised: raise.length, cleared: clear.length, flagged: keep.length + raise.length };
}

@ApiTags('Job costing')
@Controller('settings/profit-alert')
export class ProfitAlertController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'jobCosting' })
  @Get()
  async get(@Req() req: AuthRequest) {
    office(req.actor);
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: req.actor.companyId },
      select: { profitAlertBps: true },
    });
    return {
      thresholdBps: company.profitAlertBps,
      flaggedJobs: await this.db.jobProfitFlag.count({ where: { companyId: req.actor.companyId } }),
    };
  }

  /**
   * One account-wide alert, set by staff with Job costing; changing it re-evaluates every one-off job at once. Null
   * turns it off, which removes every flag and cancels a digest that has not gone out.
   */
  @RequirePermission({ switch: 'jobCosting' })
  @Put()
  save(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(settingInput, body);
    return this.db.serial(
      async (tx) => {
        const now = new Date();
        const before = await tx.company.findUniqueOrThrow({
          where: { id: req.actor.companyId },
          select: { profitAlertBps: true },
        });
        await tx.company.update({ where: { id: req.actor.companyId }, data: { profitAlertBps: input.thresholdBps } });
        const result = await evaluateProfitAlerts(tx, req.actor.companyId, now, { announce: false });
        if (input.thresholdBps === null)
          await tx.outboxEvent.updateMany({
            where: {
              companyId: req.actor.companyId,
              type: 'job.profit_digest',
              status: { in: ['PENDING', 'NEEDS_CONFIGURATION'] },
            },
            data: {
              status: 'CANCELED',
              lastError: 'PROFIT_ALERT_OFF',
              processedAt: now,
              leaseToken: null,
              leaseUntil: null,
            },
          });
        await record(tx, req.actor, 'settings.profit_alert_updated', 'company', req.actor.companyId, {
          from: before.profitAlertBps,
          to: input.thresholdBps,
          flaggedJobs: result.flagged,
        });
        return { thresholdBps: input.thresholdBps, flaggedJobs: result.flagged };
      },
      { timeout: 30_000 },
    );
  }
}

/** The automatic check (every five minutes) and the once-daily digest to administrators. */
@Injectable()
export class ProfitAlertsService {
  private readonly logger = new Logger(ProfitAlertsService.name);
  // The first check runs one interval after the process starts, not at boot.
  private lastSweep = Date.now();
  constructor(private readonly db: PrismaService) {}

  async sweepOnce(now = new Date()) {
    // A clock that moved back (or a check run for an earlier time) is not held up by the interval.
    const elapsed = now.getTime() - this.lastSweep;
    if (elapsed >= 0 && elapsed < sweepMs()) return;
    this.lastSweep = now.getTime();
    const companies = await this.db.company.findMany({
      where: { profitAlertBps: { not: null } },
      select: { id: true },
    });
    for (const { id } of companies) {
      try {
        await this.db.serial(
          async (tx) => {
            const company = await tx.company.findUniqueOrThrow({
              where: { id },
              select: { timeZone: true, profitAlertBps: true, profitDigestSentAt: true },
            });
            if (company.profitAlertBps === null) return;
            await evaluateProfitAlerts(tx, id, now, { announce: true });
            const today = localDate(now, company.timeZone);
            const sentOn = company.profitDigestSentAt ? localDate(company.profitDigestSentAt, company.timeZone) : null;
            if (!digestDue(today, localHour(now, company.timeZone), sentOn, company.profitAlertBps, digestHour()))
              return;
            // Jobs that dropped below since the last digest (the first digest lists every flagged job).
            const recent = await tx.jobProfitFlag.findMany({
              where: {
                companyId: id,
                ...(company.profitDigestSentAt ? { flaggedAt: { gt: company.profitDigestSentAt } } : {}),
              },
              select: { jobId: true },
              orderBy: [{ flaggedAt: 'asc' }, { jobId: 'asc' }],
              take: 5000,
            });
            await tx.company.update({ where: { id }, data: { profitDigestSentAt: now } });
            if (recent.length)
              await enqueue(tx, id, 'job.profit_digest', {
                jobIds: recent.map((flag) => flag.jobId),
                thresholdBps: company.profitAlertBps,
                date: today,
              });
          },
          { timeout: 30_000 },
        );
      } catch (error) {
        this.logger.warn(
          `Profit alert check failed for a company: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
  }

  /**
   * Builds the digest at delivery from current flags. It is cancelled instead when the alert is off, every listed job
   * has recovered, or the company has no active administrator.
   */
  async authorize(event: OutboxEvent, leaseToken: string, now: Date) {
    const cancel = async (reason: string) => {
      await this.db.outboxEvent.updateMany({
        where: { id: event.id, leaseToken },
        data: { status: 'CANCELED', leaseToken: null, leaseUntil: null, lastError: reason, processedAt: now },
      });
      return null;
    };
    const payload = digestPayload.safeParse(event.payload);
    if (!payload.success) return cancel('INVALID_PROFIT_DIGEST_EVENT');
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: event.companyId },
      select: { name: true, profitAlertBps: true },
    });
    if (company.profitAlertBps === null) return cancel('PROFIT_ALERT_OFF');
    const flags = await this.db.jobProfitFlag.findMany({
      where: { companyId: event.companyId, jobId: { in: payload.data.jobIds } },
      select: {
        jobId: true,
        marginBps: true,
        job: { select: { number: true, title: true, client: { select: { name: true } } } },
      },
    });
    if (!flags.length) return cancel('PROFIT_DIGEST_JOBS_RECOVERED');
    const admins = await this.db.user.findMany({
      where: { companyId: event.companyId, active: true, role: 'ADMIN' },
      select: { email: true },
      orderBy: { email: 'asc' },
    });
    if (!admins.length) return cancel('ADMIN_RECIPIENT_MISSING');
    const order = new Map(payload.data.jobIds.map((jobId, index) => [jobId, index]));
    const jobs = flags
      .sort((a, b) => order.get(a.jobId)! - order.get(b.jobId)!)
      .map((flag) => ({
        id: flag.jobId,
        number: flag.job.number,
        title: flag.job.title,
        clientName: flag.job.client.name,
        marginBps: flag.marginBps,
      }));
    const message = digestText({
      companyName: company.name,
      thresholdBps: company.profitAlertBps,
      date: payload.data.date,
      webOrigin: webOrigin(),
      jobs,
      recovered: payload.data.jobIds.length - flags.length,
    });
    return { to: admins.map((user) => user.email), ...message };
  }
}

@Module({ controllers: [ProfitAlertController], providers: [ProfitAlertsService], exports: [ProfitAlertsService] })
export class ProfitAlertsModule {}
