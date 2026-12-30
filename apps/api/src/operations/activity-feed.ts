import { Body, Controller, ForbiddenException, Get, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { seesPricing, type NoteKind } from '../common/permissions';
import { PrismaService } from '../common/prisma';
import { parse } from '../common/validation';
import {
  actionsOf,
  FEED_SIZE,
  feedAccess,
  feedRule,
  feedTypes,
  seesNoteOn,
  summaryOf,
  type FeedType,
} from './activity-feed-policy';

type Meta = Record<string, unknown>;
const meta = (value: unknown): Meta =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Meta) : {};
const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const ids = (values: unknown[]) => [
  ...new Set(values.filter((value): value is string => typeof value === 'string' && !!value)),
];

/** One feed entry: who, what, the record, its client, an amount and when. */
export type FeedEntry = {
  id: string;
  at: string;
  type: FeedType;
  action: string;
  who: string | null;
  summary: string;
  client: string | null;
  amountCents: number | null;
  visitAt: string | null;
  href: string | null;
  isNew: boolean;
};

const settingsInput = z
  .object({
    hidden: z
      .array(z.enum(feedTypes))
      .max(feedTypes.length)
      .refine((hidden) => new Set(hidden).size === hidden.length, 'Each type once'),
  })
  .strict();

/**
 * The account's activity behind the bell, read from the audit log at request time. The latest 100 entries the person
 * may see, then their hidden types; "new" means after they last opened the feed (or joined) and done by someone else;
 * amounts show only to people who see pricing. Opening the feed and customizing it change only the person's own view
 * and are not recorded in the activity log.
 */
@ApiTags('Activity feed')
@Controller('activity-feed')
export class ActivityFeedController {
  constructor(private readonly db: PrismaService) {}

  @Get() async feed(@Req() req: AuthRequest) {
    const actor = req.actor,
      access = feedAccess(actor);
    if (!access) throw new ForbiddenException('The activity feed needs permission to view clients');
    const companyId = actor.companyId;
    const user = await this.db.user.findFirstOrThrow({
      where: { id: actor.id, companyId },
      select: { activityFeedHidden: true, activityFeedSeenAt: true, createdAt: true },
    });
    const actions = actionsOf(access);
    // Only a visit's change to completed counts, so other visit edits never use up the 100.
    const rows = await this.db.auditLog.findMany({
      where: {
        companyId,
        OR: [
          { action: { in: actions.filter((action) => action !== 'visit.updated') } },
          ...(actions.includes('visit.updated')
            ? [{ action: 'visit.updated', metadata: { path: ['completed'], equals: true } }]
            : []),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      // Note entries are checked against the note's item afterwards, so a few more are read.
      take: FEED_SIZE * 2,
      include: { actor: { select: { name: true } } },
    });
    const entries = await this.project(
      actor,
      rows.filter((row) => feedRule(row.action, row.metadata)),
    );
    const since = user.activityFeedSeenAt ?? user.createdAt;
    const latest = entries
      .slice(0, FEED_SIZE)
      .map((entry) => ({ ...entry.entry, isNew: entry.at > since && entry.actorId !== actor.id }));
    const hidden = user.activityFeedHidden.filter((type): type is FeedType => (access as string[]).includes(type));
    const items = latest.filter((entry) => !hidden.includes(entry.type));
    return {
      types: access,
      hidden,
      seenAt: user.activityFeedSeenAt?.toISOString() ?? null,
      newCount: items.filter((entry) => entry.isNew).length,
      items,
    };
  }

  /**
   * Opening the feed: entries up to `through` (the newest one the person was shown) no longer mark the bell. An entry
   * that arrived after the panel loaded stays new; the marker never moves back or past now. Here "now" is the newest
   * recorded entry, on the entries' own clock (the API's clock could put the marker after an entry recorded just
   * later, which then never read as new, or after the caller's now).
   */
  @Post('seen') async seen(@Req() req: AuthRequest, @Body() body: unknown) {
    if (!feedAccess(req.actor)) throw new ForbiddenException('The activity feed needs permission to view clients');
    const input = parse(z.object({ through: z.string().datetime() }).strict(), body);
    const user = await this.db.user.findFirstOrThrow({
      where: { id: req.actor.id, companyId: req.actor.companyId },
      select: { activityFeedSeenAt: true },
    });
    const newest = await this.db.auditLog.findFirst({
      where: { companyId: req.actor.companyId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const seenAt = new Date(
      Math.max(
        Math.min(Date.parse(input.through), newest?.createdAt.getTime() ?? Date.now()),
        user.activityFeedSeenAt?.getTime() ?? 0,
      ),
    );
    await this.db.user.updateMany({
      where: { id: req.actor.id, companyId: req.actor.companyId },
      data: { activityFeedSeenAt: seenAt },
    });
    return { seenAt: seenAt.toISOString() };
  }

  /** The notification types this person hides, kept per user. */
  @Put('settings') async settings(@Req() req: AuthRequest, @Body() body: unknown) {
    if (!feedAccess(req.actor)) throw new ForbiddenException('The activity feed needs permission to view clients');
    const input = parse(settingsInput, body);
    const hidden = feedTypes.filter((type) => input.hidden.includes(type));
    await this.db.user.updateMany({
      where: { id: req.actor.id, companyId: req.actor.companyId },
      data: { activityFeedHidden: hidden },
    });
    return { hidden };
  }

  /** Reads the records the entries name (in a few queries) and builds each entry; note entries on items the person cannot view drop out. */
  private async project(
    actor: AuthRequest['actor'],
    rows: {
      id: string;
      action: string;
      entityType: string;
      entityId: string;
      metadata: unknown;
      createdAt: Date;
      actorId: string | null;
      actor: { name: string } | null;
    }[],
  ) {
    const companyId = actor.companyId,
      pricing = seesPricing(actor);
    const of = (...actions: string[]) => rows.filter((row) => actions.includes(row.action));
    const notes = await this.db.note.findMany({
      where: { companyId, id: { in: ids(of('note.created', 'note.deleted').map((row) => row.entityId)) } },
      select: { id: true, clientId: true, requestId: true, quoteId: true, jobId: true, invoiceId: true },
    });
    const noteOwner = new Map<string, { kind: NoteKind; id: string }>();
    for (const note of notes) {
      const owner: [NoteKind, string | null][] = [
        ['JOB', note.jobId],
        ['INVOICE', note.invoiceId],
        ['QUOTE', note.quoteId],
        ['REQUEST', note.requestId],
        ['CLIENT', note.clientId],
      ];
      const found = owner.find(([, id]) => id);
      if (found) noteOwner.set(note.id, { kind: found[0], id: found[1]! });
    }
    // A deleted note keeps its item in the audit details.
    for (const row of of('note.deleted')) {
      const details = meta(row.metadata),
        kind = text(details.entityType)?.toUpperCase() as NoteKind | undefined;
      if (
        !noteOwner.has(row.entityId) &&
        kind &&
        ['CLIENT', 'REQUEST', 'QUOTE', 'JOB', 'INVOICE'].includes(kind) &&
        text(details.entityId)
      )
        noteOwner.set(row.entityId, { kind, id: text(details.entityId)! });
    }
    const visits = await this.db.visit.findMany({
      where: {
        companyId,
        id: {
          in: ids(
            [
              ...of('visit.updated', 'visit.portal_confirmed'),
              ...of('checklist.completion_override').filter((row) => row.entityType === 'visit'),
            ].map((row) => row.entityId),
          ),
        },
      },
      select: { id: true, jobId: true, startAt: true },
    });
    // An assessment completed with missing checklist answers points at its request.
    const assessments = await this.db.requestAssessment.findMany({
      where: {
        companyId,
        id: {
          in: ids(
            of('checklist.completion_override')
              .filter((row) => row.entityType === 'assessment')
              .map((row) => row.entityId),
          ),
        },
      },
      select: { id: true, requestId: true },
    });
    const assessmentOf = new Map(assessments.map((assessment) => [assessment.id, assessment]));
    const visitOf = new Map(visits.map((visit) => [visit.id, visit]));
    const times = await this.db.timeEntry.findMany({
      where: { companyId, id: { in: ids(of('time.started', 'time.stopped').map((row) => row.entityId)) } },
      select: { id: true, jobId: true },
    });
    const timeOf = new Map(times.map((entry) => [entry.id, entry]));
    const owners = [...noteOwner.values()];
    const wanted = {
      client: ids([
        ...of('client.created', 'client.archived', 'client.reactivated', 'client_payment.recorded').map(
          (row) => row.entityId,
        ),
        ...of('deposit.recorded', 'job.deleted', 'invoice.deleted', 'whatsapp.opened').map(
          (row) => meta(row.metadata).clientId,
        ),
        ...owners.filter((o) => o.kind === 'CLIENT').map((o) => o.id),
      ]),
      request: ids([
        ...rows.filter((row) => row.action.startsWith('request.')).map((row) => row.entityId),
        ...owners.filter((o) => o.kind === 'REQUEST').map((o) => o.id),
        ...assessments.map((assessment) => assessment.requestId),
      ]),
      quote: ids([
        ...rows.filter((row) => row.action.startsWith('quote.')).map((row) => row.entityId),
        ...of('deposit.recorded').map((row) => meta(row.metadata).quoteId),
        ...owners.filter((o) => o.kind === 'QUOTE').map((o) => o.id),
      ]),
      job: ids([
        ...of('job.created', 'job.profit_alert').map((row) => row.entityId),
        ...visits.map((visit) => visit.jobId),
        ...times.map((entry) => entry.jobId),
        ...owners.filter((o) => o.kind === 'JOB').map((o) => o.id),
      ]),
      invoice: ids([
        ...rows
          .filter(
            (row) =>
              row.action.startsWith('invoice.') || row.action === 'deposit.applied' || row.action === 'deposit.removed',
          )
          .map((row) => row.entityId),
        ...of('payment.recorded', 'payment.refunded').map((row) => meta(row.metadata).invoiceId),
        ...owners.filter((o) => o.kind === 'INVOICE').map((o) => o.id),
      ]),
    };
    const clientName = { select: { name: true } } as const;
    const [clients, requests, quotes, jobs, invoices] = await Promise.all([
      this.db.client.findMany({ where: { companyId, id: { in: wanted.client } }, select: { id: true, name: true } }),
      this.db.serviceRequest.findMany({
        where: { companyId, id: { in: wanted.request } },
        select: { id: true, client: clientName },
      }),
      this.db.quote.findMany({
        where: { companyId, id: { in: wanted.quote } },
        select: { id: true, number: true, totalCents: true, client: clientName },
      }),
      this.db.job.findMany({
        where: { companyId, id: { in: wanted.job } },
        select: { id: true, number: true, totalCents: true, client: clientName },
      }),
      this.db.invoice.findMany({
        where: { companyId, id: { in: wanted.invoice } },
        select: { id: true, number: true, totalCents: true, client: clientName },
      }),
    ]);
    const client = new Map(clients.map((row) => [row.id, row])),
      request = new Map(requests.map((row) => [row.id, row]));
    const quote = new Map(quotes.map((row) => [row.id, row])),
      job = new Map(jobs.map((row) => [row.id, row])),
      invoice = new Map(invoices.map((row) => [row.id, row]));
    type Item = { label: string | null; href: string | null; client: string | null; totalCents: number | null };
    const none: Item = { label: null, href: null, client: null, totalCents: null };
    const itemFor = (kind: NoteKind | 'CLIENT', id: string | null | undefined): Item => {
      if (!id) return none;
      if (kind === 'CLIENT') {
        const row = client.get(id);
        return { label: 'a client', href: row ? `/clients/${id}` : null, client: row?.name ?? null, totalCents: null };
      }
      if (kind === 'REQUEST') {
        const row = request.get(id);
        return {
          label: 'a request',
          href: row ? `/requests/${id}` : null,
          client: row?.client.name ?? null,
          totalCents: null,
        };
      }
      const row = (kind === 'QUOTE' ? quote : kind === 'JOB' ? job : invoice).get(id);
      const noun = kind === 'QUOTE' ? 'quote' : kind === 'JOB' ? 'job' : 'invoice';
      return row
        ? {
            label: `${noun} #${row.number}`,
            href: `/${noun}s/${id}`,
            client: row.client.name,
            totalCents: row.totalCents,
          }
        : { label: `a ${noun}`, href: null, client: null, totalCents: null };
    };
    const built: { at: Date; actorId: string | null; entry: Omit<FeedEntry, 'isNew'> }[] = [];
    for (const row of rows) {
      const details = meta(row.metadata),
        rule = feedRule(row.action, row.metadata)!;
      let item: Item = none,
        amount: number | null = null,
        visitAt: string | null = null;
      switch (row.action.split('.')[0]) {
        case 'client':
          item =
            row.action === 'client.deleted'
              ? { label: 'a client', href: null, client: text(details.name), totalCents: null }
              : itemFor('CLIENT', row.entityId);
          break;
        case 'client_payment':
          item = { ...itemFor('CLIENT', row.entityId), label: null, totalCents: null };
          amount = Number(details.amountCents) || null;
          break;
        case 'request':
          item = itemFor('REQUEST', row.entityId);
          break;
        case 'whatsapp':
          item = itemFor('CLIENT', text(details.clientId));
          break;
        case 'quote':
          item = itemFor('QUOTE', row.entityId);
          break;
        case 'job':
          if (row.action === 'job.deleted')
            item = {
              label: details.number ? `job #${details.number}` : 'a job',
              href: null,
              client: client.get(text(details.clientId) ?? '')?.name ?? null,
              totalCents: Number(details.totalCents) || null,
            };
          else if (row.action === 'job.profit_alert')
            item = {
              ...itemFor('JOB', row.entityId),
              label: `job #${details.jobNumber ?? job.get(row.entityId)?.number ?? '?'}`,
              client: text(details.clientName) ?? job.get(row.entityId)?.client.name ?? null,
              totalCents: null,
            };
          else item = itemFor('JOB', row.entityId);
          break;
        case 'checklist':
          item = {
            ...(row.entityType === 'visit'
              ? itemFor('JOB', visitOf.get(row.entityId)?.jobId)
              : itemFor('REQUEST', assessmentOf.get(row.entityId)?.requestId)),
            totalCents: null,
          };
          break;
        case 'visit': {
          const visit = visitOf.get(row.entityId);
          item = itemFor('JOB', visit?.jobId);
          if (row.action === 'visit.portal_confirmed')
            visitAt = (visit?.startAt ?? null)?.toISOString() ?? text(details.startAt);
          break;
        }
        case 'invoice':
          item =
            row.action === 'invoice.deleted'
              ? {
                  label: details.number ? `invoice #${details.number}` : 'an invoice',
                  href: null,
                  client: client.get(text(details.clientId) ?? '')?.name ?? null,
                  totalCents: Number(details.totalCents) || null,
                }
              : itemFor('INVOICE', row.entityId);
          break;
        case 'deposit':
          item = ['deposit.recorded', 'deposit.edited', 'deposit.refunded'].includes(row.action)
            ? text(details.quoteId)
              ? itemFor('QUOTE', text(details.quoteId))
              : { ...itemFor('CLIENT', text(details.clientId)), label: null }
            : row.action === 'deposit.voided'
              ? none
              : itemFor('INVOICE', row.entityId);
          amount = Number(details.amountCents) || null;
          item = { ...item, totalCents: null };
          break;
        case 'payment':
          item = { ...itemFor('INVOICE', text(details.invoiceId)), totalCents: null };
          amount = Number(details.amountCents) || null;
          break;
        case 'note': {
          const owner = noteOwner.get(row.entityId);
          if (!owner || !seesNoteOn(actor, owner.kind)) continue;
          item = { ...itemFor(owner.kind, owner.id), totalCents: null };
          break;
        }
        case 'time': {
          const entry = timeOf.get(row.entityId);
          item = entry?.jobId ? { ...itemFor('JOB', entry.jobId), totalCents: null } : none;
          break;
        }
      }
      const who =
        rule.by === 'system' ? null : (row.actor?.name ?? (rule.by === 'client' ? (item.client ?? 'A client') : null));
      built.push({
        at: row.createdAt,
        actorId: row.actorId,
        entry: {
          id: row.id,
          at: row.createdAt.toISOString(),
          type: rule.type,
          action: row.action,
          who,
          summary: summaryOf(row.action, row.metadata, item.label),
          client: item.client,
          amountCents: pricing ? (amount ?? item.totalCents) : null,
          visitAt,
          href: item.href,
        },
      });
    }
    return built;
  }
}
