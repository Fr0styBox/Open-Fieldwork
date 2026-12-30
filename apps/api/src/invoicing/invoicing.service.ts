import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InvoicingReminder, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Actor, admin, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { localDate } from '../time/time-policy';
import { createInvoicingReminder, createInvoicingReminders, json, Tx } from './invoicing-hooks';
import {
  businessDate,
  coverageWindow,
  generateInvoicingWindows,
  openEndedThrough,
  planInput,
  PlanInput,
} from './invoicing-policy';
import { BillingService } from '../finance/billing.service';
import { fixedPeriodClaims, jobInvoiceWhere } from '../finance/billing-ledger';
import { reminderRefsInput } from './invoicing-billing';
import { effectivePermissions, satisfies, type PermissionRequirement } from '../common/permissions';
// Capabilities reflect the actor's office permissions so the UI offers only allowed actions.
const may = (actor: { role: string; permissions?: unknown }, requirement: PermissionRequirement) =>
  satisfies(effectivePermissions(actor), requirement);

const version = z.number().int().min(1),
  key = z.string().min(8).max(150);
const staffSelect = { id: true, name: true, active: true, role: true } as const;
const relationInclude = {
  job: {
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      recurringRule: true,
      billingBasis: true,
      client: { select: { id: true, name: true } },
      property: { select: { id: true, name: true, address: true } },
    },
  },
} as const;
const overlaps = (a: { periodStart: Date | null; periodEnd: Date | null }, b: { periodStart: Date; periodEnd: Date }) =>
  !!a.periodStart && !!a.periodEnd && a.periodStart < b.periodEnd && a.periodEnd > b.periodStart;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
@Injectable()
export class InvoicingService {
  constructor(
    private readonly db: PrismaService,
    private readonly billing: BillingService,
  ) {}
  private async assignee(tx: Tx, companyId: string, userId: string | null | undefined) {
    if (!userId) return null;
    const user = await tx.user.findFirst({
      where: { id: userId, companyId, active: true, role: { in: ['ADMIN', 'OFFICE'] } },
      select: staffSelect,
    });
    if (!user) throw new BadRequestException('Choose an active office staff member in this company');
    return user.id;
  }
  private async settingsView(tx: Tx, actor: Actor) {
    const settings = await tx.invoicingSettings.upsert({
      where: { companyId: actor.companyId },
      create: { companyId: actor.companyId },
      update: {},
    });
    return {
      version: settings.version,
      defaultAssignee: settings.defaultAssigneeId
        ? await tx.user.findFirst({
            where: { id: settings.defaultAssigneeId, companyId: actor.companyId },
            select: staffSelect,
          })
        : null,
      staff: await tx.user.findMany({
        where: { companyId: actor.companyId, active: true, role: { in: ['ADMIN', 'OFFICE'] } },
        select: staffSelect,
        orderBy: { name: 'asc' },
      }),
      capabilities: { canEdit: actor.role === 'ADMIN' },
    };
  }
  async settings(actor: Actor) {
    office(actor);
    return this.db.serial((tx) => this.settingsView(tx, actor));
  }
  async editSettings(actor: Actor, body: unknown) {
    admin(actor);
    const input = parse(z.object({ version, defaultAssigneeId: id.nullable() }).strict(), body);
    return this.db.serial(async (tx) => {
      const before = await this.settingsView(tx, actor);
      if (input.version !== before.version) throw new ConflictException('Settings changed; refresh first');
      const assigneeId = await this.assignee(tx, actor.companyId, input.defaultAssigneeId);
      await tx.invoicingSettings.update({
        where: { companyId: actor.companyId },
        data: { defaultAssigneeId: assigneeId, version: { increment: 1 } },
      });
      const after = await this.settingsView(tx, actor);
      await record(tx, actor, 'invoicing.settings_updated', 'company', actor.companyId, {
        before: json(before),
        after: json(after),
      });
      return after;
    });
  }
  private async job(tx: Tx, actor: Actor, jobId: string) {
    const job = await tx.job.findFirst({
      where: { id: jobId, companyId: actor.companyId },
      include: { invoicingPlan: true },
    });
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }
  private async present(tx: Tx, actor: Actor, row: InvoicingReminder, timeZone: string, now = new Date()) {
    return (await this.presentMany(tx, actor, [row], timeZone, now))[0];
  }
  /** Reminders as shown: relations, invoice links and assignees are loaded once for all rows (a year plan has 366). */
  private async presentMany(tx: Tx, actor: Actor, rows: InvoicingReminder[], timeZone: string, now = new Date()) {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id),
      assigneeIds = [...new Set(rows.flatMap((row) => (row.assigneeId ? [row.assigneeId] : [])))];
    const [targets, allLinks, staff] = await Promise.all([
      tx.invoicingReminder.findMany({
        where: { id: { in: ids }, companyId: actor.companyId },
        include: relationInclude,
      }),
      tx.invoicingReminderInvoice.findMany({
        where: { companyId: actor.companyId, reminderId: { in: ids } },
        select: { reminderId: true, invoice: { select: { id: true, number: true, status: true, totalCents: true } } },
      }),
      assigneeIds.length
        ? tx.user.findMany({
            where: { id: { in: assigneeIds }, companyId: actor.companyId },
            select: { ...staffSelect, id: true },
          })
        : Promise.resolve([]),
    ]);
    const byId = new Map(targets.map((target) => [target.id, target]));
    const assignees = new Map(staff.map((user) => [user.id, user]));
    return rows.map((row) => {
      const target = byId.get(row.id);
      if (!target) throw new NotFoundException('Invoicing reminder not found');
      const today = localDate(now, timeZone),
        reasons: string[] = [];
      if (row.state !== 'OPEN') reasons.push('REMINDER_RESOLVED');
      if (target.job.status === 'ARCHIVED') reasons.push('JOB_ARCHIVED');
      if (target.job.recurringRule && target.job.billingBasis === 'MANUAL') reasons.push('BILLING_NOT_CONFIGURED');
      if (target.job.billingBasis === 'FIXED_PERIOD' && row.coverage !== 'PERIOD')
        reasons.push('EXPLICIT_PERIOD_REQUIRED');
      const invoices = allLinks
        .filter((link) => link.reminderId === row.id)
        .map((link) => link.invoice)
        .sort((a, b) => a.number - b.number);
      return {
        id: row.id,
        version: row.version,
        jobId: row.jobId,
        jobNumber: target.job.number,
        jobTitle: target.job.title,
        client: target.job.client,
        property: target.job.property,
        planId: row.planId,
        planVersion: row.planVersion,
        source: row.source,
        dueDate: row.dueDate,
        dueClass:
          row.state === 'OPEN' ? (row.dueDate < today ? 'OVERDUE' : row.dueDate === today ? 'DUE' : 'FUTURE') : null,
        companyTimeZone: timeZone,
        coverage: row.coverage,
        visitId: row.visitId,
        coverageStartDate: row.coverageStartDate,
        coverageEndDate: row.coverageEndDate,
        coverageTimeZone: row.coverageTimeZone,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        note: row.note,
        assignee: row.assigneeId ? (assignees.get(row.assigneeId) ?? null) : null,
        state: row.state,
        manuallyEdited: row.manuallyEdited,
        invoiceId: row.invoiceId,
        invoices,
        resolutionReason: row.resolutionReason,
        resolvedAt: row.resolvedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        capabilities: {
          canEdit: row.state === 'OPEN' && may(actor, { area: 'jobs', level: 'EDIT' }),
          canDismiss: row.state === 'OPEN' && may(actor, { area: 'jobs', level: 'EDIT' }),
          canInvoice: !reasons.length && may(actor, { area: 'invoices', level: 'EDIT' }),
        },
        reasons,
      };
    });
  }
  private async zone(tx: Tx, companyId: string) {
    return (await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } })).timeZone;
  }
  private async planView(tx: Tx, actor: Actor, jobId: string) {
    const job = await this.job(tx, actor, jobId),
      zone = await this.zone(tx, actor.companyId),
      plan = job.invoicingPlan;
    const rows = await tx.invoicingReminder.findMany({
      where: { companyId: actor.companyId, jobId },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    });
    const openEnded = !!plan && ['MONTH_END', 'CUSTOM'].includes(plan.mode) && !plan.endDate;
    const generatedThrough = openEnded
      ? rows
          .filter((row) => row.planId === plan!.id && row.planVersion === plan!.version && row.source === 'CALENDAR')
          .reduce<string | null>((latest, row) => (!latest || row.dueDate > latest ? row.dueDate : latest), null)
      : null;
    return {
      jobId,
      version: plan?.version ?? 0,
      origin: plan?.origin ?? 'LEGACY',
      mode: plan?.mode ?? 'NONE',
      startDate: plan?.startDate ?? null,
      endDate: plan?.endDate ?? null,
      openEnded,
      generatedThrough,
      custom: plan?.custom ?? null,
      timeZone: plan?.timeZone ?? zone,
      billingBasis: job.billingBasis,
      reminders: await this.presentMany(tx, actor, rows, zone),
      capabilities: { canEdit: job.status !== 'ARCHIVED' && may(actor, { area: 'jobs', level: 'EDIT' }) },
    };
  }
  async plan(actor: Actor, jobId: string) {
    office(actor);
    return this.db.$transaction((tx) => this.planView(tx, actor, jobId), { isolationLevel: 'RepeatableRead' });
  }
  private async calculatePlan(tx: Tx, actor: Actor, jobId: string, input: PlanInput, now: Date) {
    const job = await this.job(tx, actor, jobId),
      timeZone = await this.zone(tx, actor.companyId),
      today = localDate(now, timeZone),
      previous = job.invoicingPlan;
    if (job.status === 'ARCHIVED') throw new ConflictException('Archived jobs cannot change invoicing plans');
    if ((previous?.version ?? 0) !== input.version)
      throw new ConflictException('Invoicing plan changed; refresh first');
    if (input.mode === 'AFTER_VISIT' && (!job.recurringRule || job.billingBasis !== 'PER_VISIT'))
      throw new BadRequestException('After-visit reminders require recurring per-visit billing');
    if (['MONTH_END', 'CUSTOM'].includes(input.mode) && (!job.recurringRule || job.billingBasis === 'MANUAL'))
      throw new BadRequestException('Choose recurring billing before a calendar invoicing plan');
    const rows = await tx.invoicingReminder.findMany({ where: { companyId: actor.companyId, jobId } });
    const replace = rows.filter(
      (row) => row.source === 'CALENDAR' && row.state === 'OPEN' && row.dueDate > today && !row.manuallyEdited,
    );
    const replaceIds = new Set(replace.map((row) => row.id));
    const retained = rows.filter((row) => row.state !== 'CANCELED' && !replaceIds.has(row.id));
    let afterDate = input.startDate;
    if (afterDate) {
      let moved = true;
      while (moved) {
        moved = false;
        for (const row of retained)
          if (
            row.coverageStartDate &&
            row.coverageEndDate &&
            row.coverageStartDate <= afterDate! &&
            row.coverageEndDate > afterDate!
          ) {
            afterDate = row.coverageEndDate;
            moved = true;
          }
      }
    }
    let dates: ReturnType<typeof generateInvoicingWindows> = [];
    // With no end date the plan starts with a year of reminders; the hourly extension keeps a year ahead.
    try {
      if (['MONTH_END', 'CUSTOM'].includes(input.mode))
        dates = generateInvoicingWindows(
          input.endDate ? input : { ...input, endDate: openEndedThrough(input.startDate!, today) },
          timeZone,
          today,
          afterDate,
        );
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    for (const date of dates)
      if (retained.some((row) => overlaps(row, date)))
        throw new ConflictException(
          'New service window overlaps retained reminder coverage; adjust the explicit range or cadence',
        );
    const warnings = dates.some((date) => date.past) ? ['PAST_ENROLLMENT'] : [];
    return {
      jobId,
      version: previous?.version ?? 0,
      mode: input.mode,
      timeZone,
      dates,
      retainedReminderIds: retained.map((row) => row.id),
      replacedReminderIds: replace.map((row) => row.id),
      warnings,
    };
  }
  async previewPlan(actor: Actor, jobId: string, body: unknown, now = new Date()) {
    office(actor);
    const input = parse(planInput, body);
    return this.db.$transaction((tx) => this.calculatePlan(tx, actor, jobId, input, now), {
      isolationLevel: 'RepeatableRead',
    });
  }
  async editPlan(actor: Actor, jobId: string, body: unknown, now = new Date()) {
    office(actor);
    const input = parse(planInput, body);
    return this.db.serial(async (tx) => {
      const preview = await this.calculatePlan(tx, actor, jobId, input, now);
      if (preview.warnings.includes('PAST_ENROLLMENT') && !input.includePast)
        throw new BadRequestException('Past reminder enrollment requires includePast:true after reviewing the preview');
      const before = await tx.jobInvoicingPlan.findUnique({ where: { jobId } });
      const data = {
        mode: input.mode,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        custom: input.custom ? json(input.custom) : Prisma.DbNull,
        timeZone: preview.timeZone,
        origin: 'EXPLICIT',
      };
      const plan = await tx.jobInvoicingPlan.upsert({
        where: { jobId },
        create: { ...data, companyId: actor.companyId, jobId },
        update: { ...data, version: { increment: 1 } },
      });
      for (const reminderId of preview.replacedReminderIds) {
        const old = await tx.invoicingReminder.findUniqueOrThrow({ where: { id: reminderId } });
        const changed = await tx.invoicingReminder.update({
          where: { id: reminderId },
          data: {
            state: 'CANCELED',
            resolutionReason: 'PLAN_REPLACED',
            resolvedAt: now,
            resolvedById: actor.id,
            version: { increment: 1 },
          },
        });
        await record(tx, actor, 'invoicing.reminder_canceled', 'invoicingReminder', reminderId, {
          before: json(old),
          after: json(changed),
          reason: 'PLAN_REPLACED',
        });
      }
      await createInvoicingReminders(
        tx,
        actor,
        preview.dates.map(({ past: _, ...date }) => ({
          ...date,
          jobId,
          planId: plan.id,
          planVersion: plan.version,
          source: 'CALENDAR',
          sourceKey: `plan:${plan.id}:${plan.version}:${date.dueDate}`,
          coverage: 'PERIOD',
          coverageTimeZone: preview.timeZone,
        })),
      );
      await record(tx, actor, 'invoicing.plan_updated', 'job', jobId, {
        before: json(before),
        after: json(plan),
        includePast: input.includePast ?? false,
      });
      return this.planView(tx, actor, jobId);
    });
  }
  async options(actor: Actor, query: unknown) {
    office(actor);
    const input = parse(
      z.object({ search: z.string().trim().max(200).optional(), jobId: id.optional() }).strict(),
      query,
    );
    const jobs = await this.db.job.findMany({
      where: {
        companyId: actor.companyId,
        ...(input.jobId ? { id: input.jobId } : {}),
        ...(input.search
          ? {
              OR: [
                { title: { contains: input.search, mode: 'insensitive' as const } },
                { client: { name: { contains: input.search, mode: 'insensitive' as const } } },
                ...(Number.isSafeInteger(Number(input.search)) ? [{ number: Number(input.search) }] : []),
              ],
            }
          : {}),
      },
      include: { client: { select: { name: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: 51,
    });
    return {
      jobs: jobs.slice(0, 50).map((job) => ({
        id: job.id,
        number: job.number,
        title: job.title,
        status: job.status,
        clientId: job.clientId,
        clientName: job.client.name,
        recurring: !!job.recurringRule,
        billingBasis: job.billingBasis,
      })),
      hasMore: jobs.length > 50,
    };
  }
  async list(actor: Actor, query: unknown, now = new Date()) {
    office(actor);
    const input = parse(
      z
        .object({
          jobId: id.optional(),
          clientId: id.optional(),
          assigneeId: id.optional(),
          search: z.string().trim().max(200).optional(),
          state: z.enum(['OPEN', 'INVOICED', 'DISMISSED', 'CANCELED']).optional(),
          due: z.enum(['FUTURE', 'DUE', 'OVERDUE', 'READY']).optional(),
          from: businessDate.optional(),
          to: businessDate.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
          offset: z.coerce.number().int().min(0).max(1000000).default(0),
        })
        .strict()
        .superRefine((value, ctx) => {
          if (
            !!value.from !== !!value.to ||
            (value.from &&
              value.to &&
              (value.from > value.to || Date.parse(value.to) - Date.parse(value.from) > 366 * 86400000))
          )
            ctx.addIssue({ code: 'custom', message: 'Supply both ordered range dates within 366 days' });
        }),
      query,
    );
    return this.db.$transaction(
      async (tx) => {
        const companyTimeZone = await this.zone(tx, actor.companyId),
          today = localDate(now, companyTimeZone);
        const where: Prisma.InvoicingReminderWhereInput = {
          companyId: actor.companyId,
          ...(input.jobId ? { jobId: input.jobId } : {}),
          ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
          ...(input.state ? { state: input.state } : {}),
          ...(input.clientId || input.search
            ? {
                job: {
                  ...(input.clientId ? { clientId: input.clientId } : {}),
                  ...(input.search
                    ? {
                        OR: [
                          { title: { contains: input.search, mode: 'insensitive' as const } },
                          { client: { name: { contains: input.search, mode: 'insensitive' as const } } },
                        ],
                      }
                    : {}),
                },
              }
            : {}),
          AND: [
            ...(input.from && input.to ? [{ dueDate: { gte: input.from, lte: input.to } }] : []),
            ...(input.due
              ? [
                  {
                    state: 'OPEN',
                    dueDate:
                      input.due === 'FUTURE'
                        ? { gt: today }
                        : input.due === 'DUE'
                          ? { equals: today }
                          : input.due === 'OVERDUE'
                            ? { lt: today }
                            : { lte: today },
                  },
                ]
              : []),
          ],
        };
        const [rows, total, groups, due, overdue] = await Promise.all([
          tx.invoicingReminder.findMany({
            where,
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            take: input.limit,
            skip: input.offset,
          }),
          tx.invoicingReminder.count({ where }),
          tx.invoicingReminder.groupBy({ by: ['state'], where, _count: true }),
          tx.invoicingReminder.count({ where: { AND: [where, { state: 'OPEN', dueDate: today }] } }),
          tx.invoicingReminder.count({ where: { AND: [where, { state: 'OPEN', dueDate: { lt: today } }] } }),
        ]);
        const count = (state: string) => groups.find((group) => group.state === state)?._count ?? 0;
        return {
          items: await this.presentMany(tx, actor, rows, companyTimeZone, now),
          total,
          limit: input.limit,
          offset: input.offset,
          hasMore: input.offset + rows.length < total,
          totals: {
            open: count('OPEN'),
            due,
            overdue,
            invoiced: count('INVOICED'),
            dismissed: count('DISMISSED'),
            canceled: count('CANCELED'),
          },
          companyTimeZone,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  private async reminder(tx: Tx, actor: Actor, reminderId: string) {
    const row = await tx.invoicingReminder.findFirst({ where: { id: reminderId, companyId: actor.companyId } });
    if (!row) throw new NotFoundException('Invoicing reminder not found');
    return row;
  }
  async get(actor: Actor, reminderId: string) {
    office(actor);
    return this.db.$transaction(
      async (tx) =>
        this.present(tx, actor, await this.reminder(tx, actor, reminderId), await this.zone(tx, actor.companyId)),
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async create(actor: Actor, body: unknown) {
    office(actor);
    const input = parse(
      z
        .object({
          jobId: id,
          dueDate: businessDate,
          coverage: z.enum(['JOB', 'VISIT', 'PERIOD']),
          visitId: id.optional(),
          coverageStartDate: businessDate.optional(),
          coverageEndDate: businessDate.optional(),
          assigneeId: id.nullable().optional(),
          note: z.string().trim().max(2000).optional(),
          idempotencyKey: key,
        })
        .strict()
        .superRefine((value, ctx) => {
          if (
            value.coverage === 'VISIT'
              ? !value.visitId || !!value.coverageStartDate || !!value.coverageEndDate
              : value.coverage === 'PERIOD'
                ? !!value.visitId || !value.coverageStartDate || !value.coverageEndDate
                : !!value.visitId || !!value.coverageStartDate || !!value.coverageEndDate
          )
            ctx.addIssue({ code: 'custom', message: 'Coverage requires exactly its own fields' });
        }),
      body,
    );
    const fingerprint = hash({ actorId: actor.id, input });
    return this.db.serial(async (tx) => {
      const existing = await tx.invoicingMutation.findUnique({
        where: { companyId_key: { companyId: actor.companyId, key: input.idempotencyKey } },
      });
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new ConflictException('Retry key already used');
        return existing.result;
      }
      const job = await this.job(tx, actor, input.jobId),
        zone = await this.zone(tx, actor.companyId);
      if (job.status === 'ARCHIVED') throw new ConflictException('Archived jobs cannot receive new invoicing work');
      const assigneeId =
        input.assigneeId !== undefined ? await this.assignee(tx, actor.companyId, input.assigneeId) : undefined;
      let period = {};
      if (input.coverage === 'JOB') {
        if (job.recurringRule && job.billingBasis !== 'PER_VISIT')
          throw new BadRequestException('Recurring JOB coverage requires per-visit billing');
        // A scheduled job still needs invoicing while installments remain.
        if (
          !job.recurringRule &&
          (await tx.invoice.count({ where: jobInvoiceWhere(actor.companyId, job.id) })) &&
          !(await tx.jobInstallment.count({ where: { jobId: job.id, charges: { none: { releasedAt: null } } } }))
        )
          throw new ConflictException('One-off job already has its invoice');
      } else if (!job.recurringRule || job.billingBasis === 'MANUAL')
        throw new BadRequestException('Configure recurring billing before visit/period reminders');
      if (input.coverage === 'VISIT') {
        const visit = await tx.visit.findFirst({
          where: {
            id: input.visitId,
            companyId: actor.companyId,
            jobId: job.id,
            status: 'COMPLETED',
            invoiceVisit: null,
          },
        });
        if (!visit || job.billingBasis !== 'PER_VISIT')
          throw new BadRequestException('Select a completed unbilled visit on this per-visit job');
        if (
          await tx.invoicingReminder.findFirst({
            where: { companyId: actor.companyId, visitId: visit.id, state: 'OPEN' },
          })
        )
          throw new ConflictException('This visit already has an open reminder');
      }
      if (input.coverage === 'PERIOD') {
        try {
          period = {
            ...coverageWindow(input.coverageStartDate!, input.coverageEndDate!, zone),
            coverageTimeZone: zone,
          };
        } catch (error) {
          throw new BadRequestException((error as Error).message);
        }
        const bounds = period as { periodStart: Date; periodEnd: Date };
        if (
          await tx.invoicingReminder.findFirst({
            where: {
              companyId: actor.companyId,
              jobId: job.id,
              state: 'OPEN',
              coverage: 'PERIOD',
              periodStart: { lt: bounds.periodEnd },
              periodEnd: { gt: bounds.periodStart },
            },
          })
        )
          throw new ConflictException('An open reminder already covers this service interval');
        if (
          job.billingBasis === 'FIXED_PERIOD' &&
          (await fixedPeriodClaims(tx, actor.companyId, job.id)).some((claim) => overlaps(claim, bounds))
        )
          throw new ConflictException('This interval overlaps an existing fixed-period invoice');
      }
      const created = await createInvoicingReminder(tx, actor, {
        jobId: job.id,
        source: 'MANUAL',
        sourceKey: `manual:${input.idempotencyKey}`,
        dueDate: input.dueDate,
        coverage: input.coverage,
        visitId: input.visitId,
        ...period,
        note: input.note,
        assigneeId,
      });
      const result = await this.present(tx, actor, created, zone);
      await tx.invoicingMutation.create({
        data: { companyId: actor.companyId, key: input.idempotencyKey, fingerprint, result: json(result) },
      });
      return result;
    });
  }
  async edit(actor: Actor, reminderId: string, body: unknown) {
    office(actor);
    const input = parse(
      z
        .object({
          version,
          dueDate: businessDate.optional(),
          assigneeId: id.nullable().optional(),
          note: z.string().trim().max(2000).nullable().optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const before = await this.reminder(tx, actor, reminderId);
      if (before.version !== input.version || before.state !== 'OPEN')
        throw new ConflictException('Reminder changed or is resolved');
      const assigneeId =
        input.assigneeId === undefined ? undefined : await this.assignee(tx, actor.companyId, input.assigneeId);
      const after = await tx.invoicingReminder.update({
        where: { id: reminderId },
        data: { dueDate: input.dueDate, assigneeId, note: input.note, manuallyEdited: true, version: { increment: 1 } },
      });
      await record(tx, actor, 'invoicing.reminder_updated', 'invoicingReminder', reminderId, {
        before: json(before),
        after: json(after),
      });
      return this.present(tx, actor, after, await this.zone(tx, actor.companyId));
    });
  }
  async dismiss(actor: Actor, reminderId: string, body: unknown) {
    office(actor);
    const input = parse(z.object({ version, reason: z.string().trim().min(1).max(1000) }).strict(), body);
    return this.db.serial(async (tx) => {
      const before = await this.reminder(tx, actor, reminderId);
      if (before.version !== input.version || before.state !== 'OPEN')
        throw new ConflictException('Reminder changed or is resolved');
      const after = await tx.invoicingReminder.update({
        where: { id: reminderId },
        data: {
          state: 'DISMISSED',
          resolutionReason: input.reason,
          resolvedAt: new Date(),
          resolvedById: actor.id,
          version: { increment: 1 },
        },
      });
      await record(tx, actor, 'invoicing.reminder_dismissed', 'invoicingReminder', reminderId, {
        before: json(before),
        after: json(after),
        reason: input.reason,
      });
      return this.present(tx, actor, after, await this.zone(tx, actor.companyId));
    });
  }
  async history(actor: Actor, reminderId: string) {
    office(actor);
    return this.db.$transaction(
      async (tx) => {
        await this.reminder(tx, actor, reminderId);
        const rows = await tx.auditLog.findMany({
          where: { companyId: actor.companyId, entityType: 'invoicingReminder', entityId: reminderId },
          include: { actor: { select: { id: true, name: true } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        });
        return {
          items: rows.map((row) => {
            const metadata = row.metadata as Prisma.JsonObject | null;
            return {
              id: row.id,
              action: row.action,
              createdAt: row.createdAt,
              actor: row.actor,
              before: metadata?.before ?? null,
              after: metadata?.after ?? null,
              reason: metadata?.reason ?? null,
            };
          }),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async previewInvoice(actor: Actor, body: unknown) {
    office(actor);
    const input = parse(
      z
        .object({
          reminders: reminderRefsInput.refine((values) => values.length > 0, 'Select reminders'),
          visitIds: z.array(id).min(1).max(52).optional(),
          periodStart: z.string().datetime({ offset: true }).optional(),
          periodEnd: z.string().datetime({ offset: true }).optional(),
        })
        .strict(),
      body,
    );
    return this.billing.previewReminders(actor, input);
  }
}
