import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { Actor, office } from '../common/access';
import { effectivePermissions, RequirePermission, satisfies, type PermissionRequirement } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { fieldChanges } from '../crm/request-activity';
import { assessmentWhenSelect, requestDisplayStatus } from '../crm/request-status';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { addDays, localDate, localMidnight, validLocalDate } from '../time/time-policy';
import {
  boardColumns,
  canMarkLost,
  cardColumn,
  cardTask,
  freshness,
  MAX_CUSTOM_STAGES,
  pipelineStages,
  quoteStage,
  requestStage,
  sortOpportunities,
  stageSection,
  stageSince,
  taskLimit,
  type CustomStage,
  type PipelineSort,
  type PipelineStage,
} from './pipeline-policy';

type Tx = Prisma.TransactionClient;
type Kind = 'request' | 'quote';
/** Access: everyone's schedule, requests and quotes edit, pricing and reports (administrators always). */
const access: PermissionRequirement[] = [
  { area: 'requests', level: 'EDIT' },
  { area: 'quotes', level: 'EDIT' },
  { schedule: 'EDIT_ALL' },
  { switch: 'showPricing' },
  { switch: 'reports' },
];
const day = z.string().refine(validLocalDate, 'Use a real date (YYYY-MM-DD)');
const optionalText = (max: number) =>
  z
    .string()
    .max(max + 200)
    .nullable()
    .optional()
    .transform((value, context) => {
      if (value === undefined) return undefined;
      const trimmed = value?.trim() ?? '';
      if (trimmed.length > max) {
        context.addIssue({ code: 'too_big', maximum: max, origin: 'string', inclusive: true, input: trimmed });
        return z.NEVER;
      }
      return trimmed || null;
    });
const boardQuery = z
  .object({
    salespersonId: z.string().min(1).max(100).optional(),
    from: day.optional(),
    to: day.optional(),
    sort: z.enum(['time_in_stage', 'created', 'value']).optional(),
    search: z.string().trim().max(120).optional(),
  })
  .strict();
const outcomeQuery = z
  .object({ type: z.enum(['won', 'lost', 'all']).optional(), from: day.optional(), to: day.optional() })
  .strict();
const salespersonInput = z.object({ salespersonId: z.string().min(1).max(100).nullable() }).strict();
const lostInput = z.object({ reason: optionalText(200) }).strict();
const taskInput = z
  .object({
    title: z.string().trim().min(1).max(120),
    instructions: optionalText(2000),
    ownerId: z.string().min(1).max(100).nullable().optional(),
    dueOn: day.nullable().optional(),
  })
  .strict();
const taskUpdate = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    instructions: optionalText(2000),
    ownerId: z.string().min(1).max(100).nullable().optional(),
    dueOn: day.nullable().optional(),
    completed: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change at least one field');

// A name, the section and the built-in stage it follows; a card is placed by stage id.
const stageKeys = pipelineStages.map(([key]) => key) as [PipelineStage, ...PipelineStage[]];
const stageName = z.string().trim().min(1, 'Name the stage').max(40, 'Use at most 40 characters');
const stageInput = z
  .object({ section: z.enum(['REQUEST', 'QUOTE']), name: stageName, afterStage: z.enum(stageKeys) })
  .strict()
  .refine(
    (value) => stageSection(value.afterStage) === value.section,
    'A stage follows a built-in stage of its own section',
  );
const stageEdit = z
  .object({
    name: stageName.optional(),
    afterStage: z.enum(stageKeys).optional(),
    position: z
      .number()
      .int()
      .min(0)
      .max(MAX_CUSTOM_STAGES - 1)
      .optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change the name or the place');
const placeInput = z.object({ stageId: z.string().min(1).max(100).nullable() }).strict();
const placementSelect = { select: { stageId: true, systemStage: true, placedAt: true } } as const;
const briefPlacement = {
  select: { stageId: true, systemStage: true, placedAt: true, stage: { select: { name: true } } },
} as const;
/** The custom stage an opportunity shows in, while it is still in the built-in stage it was placed from. */
const activeStage = (
  stage: PipelineStage | null,
  placement: { stageId: string; systemStage: string; placedAt: Date; stage: { name: string } } | null,
) =>
  placement && stage && placement.systemStage === stage
    ? { id: placement.stageId, name: placement.stage.name, since: placement.placedAt }
    : null;
const taskSelect = {
  id: true,
  title: true,
  instructions: true,
  dueOn: true,
  completedAt: true,
  createdAt: true,
  owner: { select: { id: true, name: true } },
} as const;
const person = { select: { id: true, name: true } } as const;
const activeRequest = {
  status: { in: ['NEW', 'ASSESSMENT', 'ASSESSMENT_COMPLETED'] as ('NEW' | 'ASSESSMENT' | 'ASSESSMENT_COMPLETED')[] },
};
const activeQuote = {
  status: {
    in: ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED'] as ('DRAFT' | 'AWAITING_RESPONSE' | 'CHANGES_REQUESTED')[],
  },
};

/** An opportunity that can still change: not won, lost, converted or archived. */
async function openOpportunity(tx: Tx, companyId: string, kind: Kind, id: string) {
  const found =
    kind === 'request'
      ? await tx.serviceRequest.findFirst({ where: { id, companyId }, select: { status: true } })
      : await tx.quote.findFirst({ where: { id, companyId }, select: { status: true } });
  if (!found) throw new NotFoundException(kind === 'request' ? 'Request not found' : 'Quote not found');
  const open =
    kind === 'request'
      ? ['NEW', 'ASSESSMENT', 'ASSESSMENT_COMPLETED'].includes(found.status)
      : ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED'].includes(found.status);
  if (!open)
    throw new ConflictException({
      code: 'OPPORTUNITY_CLOSED',
      message: 'This opportunity is closed: it was won, lost, converted or archived',
    });
  return found.status;
}
/** Access, checked without refusing (administrators always have it). */
const pipelineAccess = (actor: Actor) =>
  actor.role === 'ADMIN' ||
  (actor.role === 'OFFICE' && access.every((requirement) => satisfies(effectivePermissions(actor), requirement)));

/**
 * The board of open request and quote opportunities, won and lost totals, the Sales Outcomes
 * report, salesperson assignment, Mark as Lost, and opportunity tasks. Contract: docs/features/sales-pipeline.md.
 */
@ApiTags('Sales pipeline')
@Controller('pipeline')
export class PipelineController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission(...access)
  @Get()
  async board(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    office(req.actor);
    const input = parse(boardQuery, query);
    const companyId = req.actor.companyId,
      now = new Date();
    const timeZone = (await this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } }))
      .timeZone;
    const today = localDate(now, timeZone);
    const [requests, quotes, salespeople, custom] = await Promise.all([
      this.db.serviceRequest.findMany({
        where: { companyId, ...activeRequest },
        select: {
          id: true,
          title: true,
          status: true,
          approvalPending: true,
          createdAt: true,
          updatedAt: true,
          client: person,
          salesperson: person,
          assessment: { select: { ...assessmentWhenSelect, id: true, createdAt: true, completedAt: true } },
          tasks: { select: taskSelect },
          pipelinePlacement: placementSelect,
        },
      }),
      this.db.quote.findMany({
        where: { companyId, ...activeQuote },
        select: {
          id: true,
          number: true,
          title: true,
          status: true,
          totalCents: true,
          createdAt: true,
          updatedAt: true,
          sentAt: true,
          changesRequestedAt: true,
          client: person,
          salesperson: person,
          tasks: { select: taskSelect },
          pipelinePlacement: placementSelect,
        },
      }),
      this.db.user.findMany({
        where: { companyId, active: true, role: { in: ['ADMIN', 'OFFICE'] } },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.db.pipelineCustomStage.findMany({
        where: { companyId },
        select: { id: true, name: true, section: true, afterStage: true, position: true },
      }),
    ]);
    const stageIds = new Set(custom.map((stage) => stage.id));
    // A card dropped in a custom stage shows there while it is still in the built-in stage it was dropped from.
    const placed = (
      stage: PipelineStage,
      placement: { stageId: string; systemStage: string; placedAt: Date } | null,
      since: Date,
    ) => {
      const column = cardColumn(stage, placement, stageIds);
      return { column, stageSince: column === stage ? since : placement!.placedAt };
    };
    // A quote converted from a request continues that request's opportunity, so it dates from the request.
    const origins = new Map(
      (
        await this.db.serviceRequest.findMany({
          where: { companyId, convertedQuoteId: { in: quotes.map((quote) => quote.id) } },
          select: { convertedQuoteId: true, createdAt: true },
        })
      ).map((row) => [row.convertedQuoteId!, row.createdAt]),
    );
    const cards = [
      ...requests.map((request) => {
        const stage = requestStage(requestDisplayStatus(request, now, timeZone))!;
        return {
          kind: 'request' as Kind,
          id: request.id,
          number: null,
          title: request.title,
          client: request.client,
          salesperson: request.salesperson,
          valueCents: null,
          createdAt: request.createdAt,
          stage,
          ...placed(
            stage,
            request.pipelinePlacement,
            stageSince(stage, {
              createdAt: request.createdAt,
              updatedAt: request.updatedAt,
              assessmentCreatedAt: request.assessment?.createdAt,
              assessmentCompletedAt: request.assessment?.completedAt,
            }),
          ),
          tasks: request.tasks,
          assessmentId: request.assessment?.id ?? null,
          approvalPending: request.approvalPending,
        };
      }),
      ...quotes.map((quote) => {
        const stage = quoteStage(quote.status)!;
        return {
          kind: 'quote' as Kind,
          id: quote.id,
          number: quote.number,
          title: quote.title,
          client: quote.client,
          salesperson: quote.salesperson,
          valueCents: quote.totalCents,
          createdAt: origins.get(quote.id) ?? quote.createdAt,
          stage,
          ...placed(stage, quote.pipelinePlacement, stageSince(stage, quote)),
          tasks: quote.tasks,
          assessmentId: null,
          approvalPending: false,
        };
      }),
    ];
    const from = input.from ? localMidnight(input.from, timeZone) : null,
      to = input.to ? localMidnight(addDays(input.to, 1), timeZone) : null;
    const search = input.search?.toLowerCase();
    const shown = cards.filter(
      (card) =>
        (!input.salespersonId ||
          (input.salespersonId === 'unassigned' ? !card.salesperson : card.salesperson?.id === input.salespersonId)) &&
        (!from || card.createdAt >= from) &&
        (!to || card.createdAt < to) &&
        (!search ||
          card.title.toLowerCase().includes(search) ||
          card.client.name.toLowerCase().includes(search) ||
          (card.number !== null && String(card.number) === search.replace(/^#/, ''))),
    );
    const sorted = sortOpportunities(shown, (input.sort ?? 'time_in_stage') as PipelineSort);
    const view = (card: (typeof cards)[number]) => ({
      kind: card.kind,
      id: card.id,
      number: card.number,
      title: card.title,
      client: card.client,
      salesperson: card.salesperson,
      valueCents: card.valueCents,
      createdAt: card.createdAt,
      stageSince: card.stageSince,
      freshness: freshness(card.createdAt, now),
      canMarkLost: canMarkLost(card.stage),
      task: (() => {
        const task = cardTask(card.tasks, today);
        return task ? { id: task.id, title: task.title, dueOn: task.dueOn, overdue: task.overdue } : null;
      })(),
      openTasks: card.tasks.filter((task) => !task.completedAt).length,
      // The stage key, the request's assessment and whether an online booking awaits approval.
      stage: card.stage,
      assessmentId: card.assessmentId,
      approvalPending: card.approvalPending,
      // The column it shows in (a custom stage id, or the built-in stage).
      column: card.column,
    });
    const outcomes = await this.outcomes(companyId, localMidnight(addDays(today, -29), timeZone), null);
    const total = (rows: { totalCents: number }[]) => ({
      count: rows.length,
      valueCents: rows.reduce((sum, row) => sum + row.totalCents, 0),
    });
    return {
      stages: boardColumns(custom as CustomStage[]).map((column) => {
        const items = sorted.filter((card) => card.column === column.key);
        return {
          ...column,
          count: items.length,
          valueCents: items.reduce((sum, card) => sum + (card.valueCents ?? 0), 0),
          items: items.map(view),
        };
      }),
      // The boxes above the board count the last 30 days, including today.
      won30: total(outcomes.filter((row) => row.outcome === 'WON')),
      lost30: total(outcomes.filter((row) => row.outcome === 'LOST')),
      salespeople,
      total: shown.length,
    };
  }

  /** Won and lost opportunities by the date they closed (all time without a range). */
  @RequirePermission(...access)
  @Get('outcomes')
  async outcomeReport(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    office(req.actor);
    const input = parse(outcomeQuery, query);
    const timeZone = (
      await this.db.company.findUniqueOrThrow({ where: { id: req.actor.companyId }, select: { timeZone: true } })
    ).timeZone;
    const rows = await this.outcomes(
      req.actor.companyId,
      input.from ? localMidnight(input.from, timeZone) : null,
      input.to ? localMidnight(addDays(input.to, 1), timeZone) : null,
    );
    const type = input.type ?? 'all';
    const items = rows
      .filter((row) => type === 'all' || row.outcome === type.toUpperCase())
      .sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime() || a.id.localeCompare(b.id));
    const total = (outcome: string) => {
      const matching = rows.filter((row) => row.outcome === outcome);
      return { count: matching.length, valueCents: matching.reduce((sum, row) => sum + row.totalCents, 0) };
    };
    return { items, won: total('WON'), lost: total('LOST') };
  }

  @RequirePermission(...access)
  @Get('requests/:id')
  requestBrief(@Req() req: AuthRequest, @Param('id') id: string) {
    office(req.actor);
    return this.brief(req.actor, 'request', id);
  }
  @RequirePermission(...access)
  @Get('quotes/:id')
  quoteBrief(@Req() req: AuthRequest, @Param('id') id: string) {
    office(req.actor);
    return this.brief(req.actor, 'quote', id);
  }

  @RequirePermission(...access)
  @Patch('requests/:id/salesperson')
  requestSalesperson(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.assign(req.actor, 'request', id, body);
  }
  @RequirePermission(...access)
  @Patch('quotes/:id/salesperson')
  quoteSalesperson(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.assign(req.actor, 'quote', id, body);
  }

  /** Mark as Lost archives the request or quote (so it also needs that area's delete right, as archiving does). */
  @RequirePermission(...access, { area: 'requests', level: 'DELETE' })
  @Post('requests/:id/lost')
  requestLost(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.lose(req.actor, 'request', id, body);
  }
  @RequirePermission(...access, { area: 'quotes', level: 'DELETE' })
  @Post('quotes/:id/lost')
  quoteLost(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.lose(req.actor, 'quote', id, body);
  }

  @RequirePermission(...access)
  @Post('requests/:id/tasks')
  requestTask(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.addTask(req.actor, 'request', id, body);
  }
  @RequirePermission(...access)
  @Post('quotes/:id/tasks')
  quoteTask(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.addTask(req.actor, 'quote', id, body);
  }

  /** Edit, complete or reopen a task (within five open and five completed per opportunity). */
  @RequirePermission(...access)
  @Patch('tasks/:id')
  updateTask(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(taskUpdate, body);
    return this.db.serial(async (tx) => {
      const task = await tx.opportunityTask.findFirst({
        where: { id, companyId: req.actor.companyId },
        select: { id: true, requestId: true, quoteId: true, completedAt: true },
      });
      if (!task) throw new NotFoundException('Task not found');
      await openOpportunity(
        tx,
        req.actor.companyId,
        task.requestId ? 'request' : 'quote',
        (task.requestId ?? task.quoteId)!,
      );
      if (input.ownerId) await this.teamMember(tx, req.actor.companyId, input.ownerId, 'owner');
      const completing = input.completed === true && !task.completedAt,
        reopening = input.completed === false && !!task.completedAt;
      if (completing || reopening) {
        const siblings = await tx.opportunityTask.findMany({
          where: {
            companyId: req.actor.companyId,
            ...(task.requestId ? { requestId: task.requestId } : { quoteId: task.quoteId }),
            NOT: { id },
          },
          select: { completedAt: true },
        });
        const limit = taskLimit(siblings, completing ? 'completed' : 'open');
        if (limit) throw new ConflictException({ code: 'TASK_LIMIT', message: limit });
      }
      const updated = await tx.opportunityTask.update({
        where: { id },
        data: {
          title: input.title,
          instructions: input.instructions,
          ownerId: input.ownerId,
          dueOn: input.dueOn,
          ...(completing
            ? { completedAt: new Date(), completedById: req.actor.id }
            : reopening
              ? { completedAt: null, completedById: null }
              : {}),
        },
        select: taskSelect,
      });
      await record(
        tx,
        req.actor,
        completing
          ? 'opportunity_task.completed'
          : reopening
            ? 'opportunity_task.reopened'
            : 'opportunity_task.updated',
        'opportunity_task',
        id,
        { fields: Object.keys(input) },
      );
      return updated;
    });
  }

  @RequirePermission(...access)
  @Delete('tasks/:id')
  deleteTask(@Req() req: AuthRequest, @Param('id') id: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const task = await tx.opportunityTask.findFirst({
        where: { id, companyId: req.actor.companyId },
        select: { id: true, title: true, requestId: true, quoteId: true },
      });
      if (!task) throw new NotFoundException('Task not found');
      await tx.opportunityTask.delete({ where: { id } });
      await record(tx, req.actor, 'opportunity_task.deleted', 'opportunity_task', id, {
        title: task.title,
        requestId: task.requestId,
        quoteId: task.quoteId,
      });
      return { deleted: true };
    });
  }

  /** A custom stage after a built-in stage of its section, last in that place; at most 25. */
  @RequirePermission(...access)
  @Post('stages')
  addStage(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(stageInput, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      if ((await tx.pipelineCustomStage.count({ where: { companyId } })) >= MAX_CUSTOM_STAGES)
        throw new ConflictException({
          code: 'STAGE_LIMIT',
          message: `A pipeline has at most ${MAX_CUSTOM_STAGES} custom stages`,
        });
      const last = await tx.pipelineCustomStage.findFirst({
        where: { companyId, afterStage: input.afterStage },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      const stage = await tx.pipelineCustomStage.create({
        data: {
          companyId,
          section: input.section,
          name: input.name,
          afterStage: input.afterStage,
          position: (last?.position ?? -1) + 1,
        },
        select: { id: true, name: true, section: true, afterStage: true, position: true },
      });
      await record(tx, req.actor, 'pipeline.stage_created', 'pipeline_stage', stage.id, {
        name: stage.name,
        section: stage.section,
        afterStage: stage.afterStage,
      });
      return stage;
    });
  }

  /** Rename a custom stage, or move it after another built-in stage of its section and/or to a position there. */
  @RequirePermission(...access)
  @Patch('stages/:id')
  editStage(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(stageEdit, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      const stage = await tx.pipelineCustomStage.findFirst({ where: { id, companyId } });
      if (!stage) throw new NotFoundException('Stage not found');
      const afterStage = input.afterStage ?? (stage.afterStage as PipelineStage);
      if (stageSection(afterStage) !== stage.section) throw new BadRequestException('A stage stays in its own section');
      const moving = input.afterStage !== undefined || input.position !== undefined;
      if (moving) {
        const group = await tx.pipelineCustomStage.findMany({
          where: { companyId, afterStage, NOT: { id } },
          orderBy: { position: 'asc' },
          select: { id: true },
        });
        const index = Math.min(
          input.position ?? (afterStage === stage.afterStage ? stage.position : group.length),
          group.length,
        );
        const order = [...group.slice(0, index).map((row) => row.id), id, ...group.slice(index).map((row) => row.id)];
        // The order key is deferred, so the positions can be rewritten in any order inside this transaction.
        for (const [position, stageId] of order.entries())
          await tx.pipelineCustomStage.update({
            where: { id: stageId },
            data: { position, ...(stageId === id ? { afterStage } : {}) },
          });
        if (afterStage !== stage.afterStage) {
          const left = await tx.pipelineCustomStage.findMany({
            where: { companyId, afterStage: stage.afterStage },
            orderBy: { position: 'asc' },
            select: { id: true },
          });
          for (const [position, row] of left.entries())
            await tx.pipelineCustomStage.update({ where: { id: row.id }, data: { position } });
        }
      }
      const updated = await tx.pipelineCustomStage.update({
        where: { id },
        data: { ...(input.name !== undefined ? { name: input.name } : {}) },
        select: { id: true, name: true, section: true, afterStage: true, position: true },
      });
      await record(tx, req.actor, 'pipeline.stage_updated', 'pipeline_stage', id, {
        before: { name: stage.name, afterStage: stage.afterStage, position: stage.position },
        after: { name: updated.name, afterStage: updated.afterStage, position: updated.position },
      });
      return updated;
    });
  }

  /** Delete a custom stage; the cards in it return to their built-in stages. */
  @RequirePermission(...access)
  @Delete('stages/:id')
  deleteStage(@Req() req: AuthRequest, @Param('id') id: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      const stage = await tx.pipelineCustomStage.findFirst({ where: { id, companyId } });
      if (!stage) throw new NotFoundException('Stage not found');
      const returned = await tx.pipelinePlacement.count({ where: { companyId, stageId: id } });
      await tx.pipelineCustomStage.delete({ where: { id } });
      const left = await tx.pipelineCustomStage.findMany({
        where: { companyId, afterStage: stage.afterStage },
        orderBy: { position: 'asc' },
        select: { id: true },
      });
      for (const [position, row] of left.entries())
        await tx.pipelineCustomStage.update({ where: { id: row.id }, data: { position } });
      await record(tx, req.actor, 'pipeline.stage_deleted', 'pipeline_stage', id, {
        name: stage.name,
        section: stage.section,
        returnedCards: returned,
      });
      return { deleted: true, returnedCards: returned };
    });
  }

  /** Puts a card in a custom stage, from any stage; null takes it back out. */
  @RequirePermission(...access)
  @Put('requests/:id/stage')
  requestPlace(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.place(req.actor, 'request', id, body);
  }
  @RequirePermission(...access)
  @Put('quotes/:id/stage')
  quotePlace(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    return this.place(req.actor, 'quote', id, body);
  }

  private place(actor: Actor, kind: Kind, id: string, body: unknown) {
    const input = parse(placeInput, body);
    return this.db.serial(async (tx) => {
      const companyId = actor.companyId;
      await openOpportunity(tx, companyId, kind, id);
      const target = kind === 'request' ? { requestId: id } : { quoteId: id };
      if (input.stageId === null) {
        const removed = await tx.pipelinePlacement.deleteMany({ where: { companyId, ...target } });
        if (removed.count) await record(tx, actor, `${kind}.pipeline_stage_set`, kind, id, { stage: null });
        return { stageId: null };
      }
      const stage = await tx.pipelineCustomStage.findFirst({
        where: { id: input.stageId, companyId },
        select: { id: true, name: true },
      });
      if (!stage) throw new BadRequestException("Choose one of this pipeline's custom stages");
      const { timeZone } = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
      const systemStage =
        kind === 'request'
          ? requestStage(
              requestDisplayStatus(
                await tx.serviceRequest.findFirstOrThrow({
                  where: { id, companyId },
                  select: { status: true, approvalPending: true, assessment: { select: assessmentWhenSelect } },
                }),
                new Date(),
                timeZone,
              ),
            )
          : quoteStage(
              (await tx.quote.findFirstOrThrow({ where: { id, companyId }, select: { status: true } })).status,
            );
      if (!systemStage)
        throw new ConflictException({ code: 'OPPORTUNITY_CLOSED', message: 'This opportunity is not on the board' });
      const data = { companyId, stageId: stage.id, systemStage, placedAt: new Date(), placedById: actor.id };
      if (kind === 'request')
        await tx.pipelinePlacement.upsert({
          where: { requestId: id },
          create: { ...data, requestId: id },
          update: data,
        });
      else
        await tx.pipelinePlacement.upsert({ where: { quoteId: id }, create: { ...data, quoteId: id }, update: data });
      await record(tx, actor, `${kind}.pipeline_stage_set`, kind, id, {
        stage: stage.name,
        stageId: stage.id,
        systemStage,
      });
      return { stageId: stage.id, systemStage };
    });
  }

  private async brief(actor: Actor, kind: Kind, id: string) {
    const companyId = actor.companyId,
      now = new Date();
    const timeZone = (await this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } }))
      .timeZone;
    // Open tasks first, by due date (undated last), then completed ones.
    const tasks = {
      select: taskSelect,
      orderBy: [
        { completedAt: { sort: 'asc', nulls: 'first' } },
        { dueOn: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
    } satisfies Prisma.OpportunityTaskFindManyArgs;
    const client = { select: { id: true, name: true, email: true, phone: true } } as const;
    if (kind === 'request') {
      const request = await this.db.serviceRequest.findFirst({
        where: { id, companyId },
        select: {
          id: true,
          title: true,
          description: true,
          status: true,
          approvalPending: true,
          createdAt: true,
          updatedAt: true,
          fromPortal: true,
          lostAt: true,
          lostReason: true,
          client,
          property: { select: { name: true, address: true } },
          salesperson: person,
          assessment: { select: { ...assessmentWhenSelect, createdAt: true, completedAt: true } },
          tasks,
          pipelinePlacement: briefPlacement,
        },
      });
      if (!request) throw new NotFoundException('Request not found');
      const stage = requestStage(requestDisplayStatus(request, now, timeZone));
      const { pipelinePlacement, ...requestFields } = request;
      const customStage = activeStage(stage, pipelinePlacement);
      return {
        kind,
        ...requestFields,
        number: null,
        valueCents: null,
        stage,
        customStage,
        canMarkLost: canMarkLost(stage),
        stageSince: customStage
          ? customStage.since
          : stage
            ? stageSince(stage, {
                createdAt: request.createdAt,
                updatedAt: request.updatedAt,
                assessmentCreatedAt: request.assessment?.createdAt,
                assessmentCompletedAt: request.assessment?.completedAt,
              })
            : null,
      };
    }
    const quote = await this.db.quote.findFirst({
      where: { id, companyId },
      select: {
        id: true,
        number: true,
        title: true,
        description: true,
        status: true,
        totalCents: true,
        createdAt: true,
        updatedAt: true,
        sentAt: true,
        changesRequestedAt: true,
        changeRequest: true,
        lostAt: true,
        lostReason: true,
        client,
        property: { select: { name: true, address: true } },
        salesperson: person,
        tasks,
        pipelinePlacement: briefPlacement,
      },
    });
    if (!quote) throw new NotFoundException('Quote not found');
    const stage = quoteStage(quote.status);
    const origin = await this.db.serviceRequest.findFirst({
      where: { companyId, convertedQuoteId: quote.id },
      select: { id: true, createdAt: true },
    });
    const { pipelinePlacement, ...quoteFields } = quote;
    const customStage = activeStage(stage, pipelinePlacement);
    // In a custom stage, the time in stage counts from when the card was placed there.
    return {
      kind,
      ...quoteFields,
      valueCents: quote.totalCents,
      requestId: origin?.id ?? null,
      createdAt: origin?.createdAt ?? quote.createdAt,
      stage,
      customStage,
      canMarkLost: canMarkLost(stage),
      stageSince: customStage ? customStage.since : stage ? stageSince(stage, quote) : null,
    };
  }

  /** The opportunity must still be on the board. */

  private async teamMember(tx: Tx, companyId: string, userId: string, role: 'salesperson' | 'owner') {
    const user = await tx.user.findFirst({
      where: { id: userId, companyId, active: true },
      select: { id: true, name: true },
    });
    if (!user) throw new BadRequestException(`Choose an active team member as the ${role}`);
    return user;
  }

  /** One salesperson per opportunity, set on the request or quote itself (and carried on conversion). */
  private assign(actor: Actor, kind: Kind, id: string, body: unknown) {
    const input = parse(salespersonInput, body);
    return this.db.serial(async (tx) => {
      await openOpportunity(tx, actor.companyId, kind, id);
      const salesperson = input.salespersonId
        ? await this.teamMember(tx, actor.companyId, input.salespersonId, 'salesperson')
        : null;
      if (kind === 'request')
        await tx.serviceRequest.update({ where: { id }, data: { salespersonId: salesperson?.id ?? null } });
      else await tx.quote.update({ where: { id }, data: { salespersonId: salesperson?.id ?? null } });
      await record(tx, actor, `${kind}.salesperson_updated`, kind, id, {
        salespersonId: salesperson?.id ?? null,
        salesperson: salesperson?.name ?? null,
      });
      return { salesperson };
    });
  }

  /**
   * Mark as Lost (not from Draft quote): the request or quote is archived with the optional reason. A lost request's
   * open tasks are completed and its scheduled assessment cancelled; a lost quote's tasks are deleted and its
   * follow-ups stop.
   */
  private lose(actor: Actor, kind: Kind, id: string, body: unknown) {
    const input = parse(lostInput, body ?? {});
    return this.db.serial(async (tx) => {
      const status = await openOpportunity(tx, actor.companyId, kind, id);
      const now = new Date();
      const lost = { status: 'ARCHIVED' as const, lostAt: now, lostById: actor.id, lostReason: input.reason ?? null };
      if (kind === 'request') {
        const cancelled = await tx.requestAssessment.updateMany({
          where: { requestId: id, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } },
          data: { status: 'CANCELLED' },
        });
        const completed = await tx.opportunityTask.updateMany({
          where: { companyId: actor.companyId, requestId: id, completedAt: null },
          data: { completedAt: now, completedById: actor.id },
        });
        // Marking a booking that awaits approval as lost declines it and frees its held time.
        await tx.serviceRequest.update({ where: { id }, data: { ...lost, approvalPending: false } });
        await record(tx, actor, 'request.lost', 'request', id, {
          reason: lost.lostReason,
          changes: fieldChanges([['status', status, 'ARCHIVED']]),
          cancelledAssessments: cancelled.count,
          completedTasks: completed.count,
        });
      } else {
        if (status === 'DRAFT')
          throw new ConflictException({
            code: 'DRAFT_QUOTE',
            message: 'A draft quote cannot be marked as lost; archive it instead',
          });
        const deleted = await tx.opportunityTask.deleteMany({ where: { companyId: actor.companyId, quoteId: id } });
        await tx.quote.update({ where: { id }, data: lost });
        await cancelDocumentReminders(tx, actor.companyId, 'QUOTE', id, 'DOCUMENT_INELIGIBLE', now);
        await record(tx, actor, 'quote.lost', 'quote', id, {
          reason: lost.lostReason,
          from: status,
          deletedTasks: deleted.count,
        });
      }
      return { lost: true, lostAt: now, reason: lost.lostReason };
    });
  }

  private addTask(actor: Actor, kind: Kind, id: string, body: unknown) {
    const input = parse(taskInput, body);
    return this.db.serial(async (tx) => {
      await openOpportunity(tx, actor.companyId, kind, id);
      if (input.ownerId) await this.teamMember(tx, actor.companyId, input.ownerId, 'owner');
      const where = { companyId: actor.companyId, ...(kind === 'request' ? { requestId: id } : { quoteId: id }) };
      const limit = taskLimit(await tx.opportunityTask.findMany({ where, select: { completedAt: true } }), 'open');
      if (limit) throw new ConflictException({ code: 'TASK_LIMIT', message: limit });
      const task = await tx.opportunityTask.create({
        data: {
          ...where,
          title: input.title,
          instructions: input.instructions ?? null,
          ownerId: input.ownerId ?? null,
          dueOn: input.dueOn ?? null,
          createdById: actor.id,
        },
        select: taskSelect,
      });
      await record(tx, actor, 'opportunity_task.created', 'opportunity_task', task.id, {
        [kind === 'request' ? 'requestId' : 'quoteId']: id,
        title: task.title,
      });
      return task;
    });
  }

  /** Won and lost opportunities that closed in [from, to). */
  private async outcomes(companyId: string, from: Date | null, to: Date | null) {
    const range = (field: string) =>
      from || to ? { [field]: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {};
    const [wonQuotes, lostQuotes, lostRequests, wonRequests] = await Promise.all([
      this.db.quote.findMany({
        where: {
          companyId,
          status: { in: ['APPROVED', 'CONVERTED'] },
          approvedAt: { not: null },
          ...range('approvedAt'),
        },
        select: {
          id: true,
          number: true,
          title: true,
          totalCents: true,
          createdAt: true,
          approvedAt: true,
          client: person,
        },
      }),
      this.db.quote.findMany({
        where: { companyId, lostAt: { not: null }, ...range('lostAt') },
        select: {
          id: true,
          number: true,
          title: true,
          totalCents: true,
          createdAt: true,
          lostAt: true,
          lostReason: true,
          client: person,
        },
      }),
      this.db.serviceRequest.findMany({
        where: { companyId, lostAt: { not: null }, ...range('lostAt') },
        select: { id: true, title: true, createdAt: true, lostAt: true, lostReason: true, client: person },
      }),
      // A request converted straight to a job is won when it converted (converted requests are not edited afterwards).
      this.db.serviceRequest.findMany({
        where: { companyId, status: 'CONVERTED', convertedJobId: { not: null }, ...range('updatedAt') },
        select: { id: true, title: true, createdAt: true, updatedAt: true, convertedJobId: true, client: person },
      }),
    ]);
    const origins = new Map(
      (
        await this.db.serviceRequest.findMany({
          where: { companyId, convertedQuoteId: { in: [...wonQuotes, ...lostQuotes].map((quote) => quote.id) } },
          select: { convertedQuoteId: true, createdAt: true },
        })
      ).map((row) => [row.convertedQuoteId!, row.createdAt]),
    );
    const jobTotals = new Map(
      (
        await this.db.job.findMany({
          where: { companyId, id: { in: wonRequests.map((row) => row.convertedJobId!) } },
          select: { id: true, totalCents: true },
        })
      ).map((job) => [job.id, job.totalCents]),
    );
    return [
      ...wonQuotes.map((quote) => ({
        outcome: 'WON',
        kind: 'quote' as Kind,
        id: quote.id,
        number: quote.number,
        title: quote.title,
        client: quote.client,
        createdAt: origins.get(quote.id) ?? quote.createdAt,
        closedAt: quote.approvedAt!,
        totalCents: quote.totalCents,
        lostReason: null,
      })),
      ...lostQuotes.map((quote) => ({
        outcome: 'LOST',
        kind: 'quote' as Kind,
        id: quote.id,
        number: quote.number,
        title: quote.title,
        client: quote.client,
        createdAt: origins.get(quote.id) ?? quote.createdAt,
        closedAt: quote.lostAt!,
        totalCents: quote.totalCents,
        lostReason: quote.lostReason,
      })),
      ...lostRequests.map((request) => ({
        outcome: 'LOST',
        kind: 'request' as Kind,
        id: request.id,
        number: null,
        title: request.title,
        client: request.client,
        createdAt: request.createdAt,
        closedAt: request.lostAt!,
        totalCents: 0,
        lostReason: request.lostReason,
      })),
      ...wonRequests.map((request) => ({
        outcome: 'WON',
        kind: 'request' as Kind,
        id: request.id,
        number: null,
        title: request.title,
        client: request.client,
        createdAt: request.createdAt,
        closedAt: request.updatedAt,
        totalCents: jobTotals.get(request.convertedJobId!) ?? 0,
        lostReason: null,
      })),
    ];
  }
}

/**
 * Opportunity tasks with a due date for the schedule. People with pipeline access see everyone's; anyone else sees
 * the tasks they own and may complete or reopen them.
 */
@ApiTags('Sales pipeline')
@Controller('opportunity-tasks')
export class OpportunityTasksController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    const input = parse(
      z
        .object({ from: day, to: day, crewId: z.string().min(1).max(100).optional() })
        .strict()
        .refine((value) => value.from <= value.to, 'End on or after the start')
        .refine((value) => addDays(value.from, 62) >= value.to, 'Choose at most 62 days'),
      query,
    );
    // With the schedule's crew filter, tasks owned by the crew's current members.
    const crew = input.crewId
      ? await this.db.crew.findFirst({
          where: { id: input.crewId, companyId: req.actor.companyId },
          select: { members: { select: { userId: true } } },
        })
      : null;
    if (input.crewId && !crew) throw new NotFoundException('Crew not found');
    const rows = await this.db.opportunityTask.findMany({
      where: {
        companyId: req.actor.companyId,
        dueOn: { gte: input.from, lte: input.to },
        ...(pipelineAccess(req.actor) ? {} : { ownerId: req.actor.id }),
        ...(crew ? { AND: [{ ownerId: { in: crew.members.map((member) => member.userId) } }] } : {}),
      },
      select: {
        ...taskSelect,
        request: { select: { id: true, title: true, client: person } },
        quote: { select: { id: true, number: true, title: true, client: person } },
      },
      orderBy: [{ dueOn: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(({ request, quote, ...task }) => ({
      ...task,
      opportunity: request
        ? { kind: 'request' as Kind, id: request.id, number: null, title: request.title, client: request.client }
        : { kind: 'quote' as Kind, id: quote!.id, number: quote!.number, title: quote!.title, client: quote!.client },
    }));
  }

  /** Complete or reopen a task: its owner, or anyone with pipeline access (within five open and five completed). */
  @Patch(':id') async complete(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = parse(z.object({ completed: z.boolean() }).strict(), body);
    return this.db.serial(async (tx) => {
      const task = await tx.opportunityTask.findFirst({
        where: { id, companyId: req.actor.companyId, ...(pipelineAccess(req.actor) ? {} : { ownerId: req.actor.id }) },
        select: { id: true, requestId: true, quoteId: true, completedAt: true },
      });
      if (!task) throw new NotFoundException('Task not found');
      await openOpportunity(
        tx,
        req.actor.companyId,
        task.requestId ? 'request' : 'quote',
        (task.requestId ?? task.quoteId)!,
      );
      const completing = input.completed && !task.completedAt,
        reopening = !input.completed && !!task.completedAt;
      if (!completing && !reopening) return tx.opportunityTask.findUniqueOrThrow({ where: { id }, select: taskSelect });
      const siblings = await tx.opportunityTask.findMany({
        where: {
          companyId: req.actor.companyId,
          ...(task.requestId ? { requestId: task.requestId } : { quoteId: task.quoteId }),
          NOT: { id },
        },
        select: { completedAt: true },
      });
      const limit = taskLimit(siblings, completing ? 'completed' : 'open');
      if (limit) throw new ConflictException({ code: 'TASK_LIMIT', message: limit });
      const updated = await tx.opportunityTask.update({
        where: { id },
        data: completing
          ? { completedAt: new Date(), completedById: req.actor.id }
          : { completedAt: null, completedById: null },
        select: taskSelect,
      });
      await record(
        tx,
        req.actor,
        completing ? 'opportunity_task.completed' : 'opportunity_task.reopened',
        'opportunity_task',
        id,
        { fields: ['completed'], from: 'schedule' },
      );
      return updated;
    });
  }
}

@Module({ controllers: [PipelineController, OpportunityTasksController] })
export class PipelineModule {}
