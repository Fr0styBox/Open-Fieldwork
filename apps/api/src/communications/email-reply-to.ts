import { BadRequestException, Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office, type Actor } from '../common/access';
import { effectivePermissions, type RecordArea } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * For requests, quotes, jobs and invoices, replies to the client emails of that type go to the person who sent the
 * email (the default), the company email, or a chosen team member who can view, create and edit that type; each email
 * can change it on the send screen. The chosen person (or the company inbox) also gets that type's notices. A
 * deactivated person returns replies to the sender; an email nobody can be found for goes, in turn, to the sender,
 * the company email, then the first administrator. Contract: docs/features/email-templates.md.
 */
export const replyItemTypes = ['REQUESTS', 'QUOTES', 'JOBS', 'INVOICES'] as const;
export type ReplyItemType = (typeof replyItemTypes)[number];
const areaOf: Record<ReplyItemType, RecordArea> = {
  REQUESTS: 'requests',
  QUOTES: 'quotes',
  JOBS: 'jobs',
  INVOICES: 'invoices',
};
const itemParam = z.enum(replyItemTypes);
/** A choice: the sender (no row), the company email, or a team member. */
export const replyChoiceInput = z
  .object({ target: z.enum(['SENDER', 'COMPANY', 'USER']), userId: id.optional() })
  .strict()
  .refine(
    (value) => (value.target === 'USER') === !!value.userId,
    'Choose the team member, and only for a team member',
  );
export type ReplyChoice = z.infer<typeof replyChoiceInput>;

/** Whether a team member can receive replies for the type: an active administrator, or an office user who edits it. */
export function mayReceiveReplies(
  user: { role: string; active: boolean; permissions?: unknown },
  itemType: ReplyItemType,
) {
  if (!user.active) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role !== 'OFFICE') return false;
  const level = effectivePermissions(user)[areaOf[itemType]];
  return level === 'EDIT' || level === 'DELETE';
}

/** Checks a chosen team member for a type (400 otherwise). */
export async function checkReplyChoice(db: Db, companyId: string, itemType: ReplyItemType, choice: ReplyChoice) {
  if (choice.target !== 'USER') return;
  const user = await db.user.findFirst({
    where: { id: choice.userId, companyId },
    select: { role: true, active: true, permissions: true },
  });
  if (!user || !mayReceiveReplies(user, itemType))
    throw new BadRequestException(`Choose an active team member who can edit ${areaOf[itemType]}`);
}

/** The client emails each type covers; others (staff notices and the like) carry no Reply-To. Some types are looked up. */
const clientEmailTypes: Record<string, ReplyItemType | null | 'LOOKUP'> = {
  'request.received_confirmation': 'REQUESTS',
  'request.booking_confirmed': 'REQUESTS',
  'request.booking_declined': 'REQUESTS',
  'quote.send_requested': 'QUOTES',
  'quote.approval_confirmation': 'QUOTES',
  'invoice.send_requested': 'INVOICES',
  'invoice.void_notice': 'INVOICES',
  'payment.receipt_requested': 'INVOICES',
  'client_payment.receipt_requested': 'INVOICES',
  'deposit.receipt_requested': 'INVOICES',
  'client.statement_requested': 'INVOICES',
  'job.signature_copy': 'JOBS',
  'job.follow_up': 'JOBS',
  'chemical_treatment.email_requested': 'JOBS',
  'checklist.email_requested': 'JOBS',
  // Not of one type: replies go to the sender, else the company email.
  'client.general_email': null,
  'portal.login_email': null,
  'reminder.send_requested': 'LOOKUP',
  'appointment.reminder': 'LOOKUP',
  'automation.notify': 'LOOKUP',
};
async function lookupType(
  db: Db,
  event: { id: string; type: string; payload: unknown },
): Promise<ReplyItemType | null> {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (event.type === 'automation.notify')
    return payload.entity === 'QUOTE' ? 'QUOTES' : payload.entity === 'INVOICE' ? 'INVOICES' : null;
  if (event.type === 'appointment.reminder') {
    const reminder = await db.appointmentReminder.findFirst({
      where: { outboxId: event.id },
      select: { visitId: true },
    });
    return reminder ? (reminder.visitId ? 'JOBS' : 'REQUESTS') : null;
  }
  const occurrence =
    typeof payload.occurrenceId === 'string'
      ? await db.reminderOccurrence.findFirst({
          where: { id: payload.occurrenceId },
          select: { episode: { select: { quoteId: true, invoiceId: true } } },
        })
      : null;
  return occurrence?.episode.quoteId ? 'QUOTES' : occurrence?.episode.invoiceId ? 'INVOICES' : null;
}
const activeEmail = async (db: Db, companyId: string, userId: string | null | undefined) =>
  userId
    ? ((await db.user.findFirst({ where: { id: userId, companyId, active: true }, select: { email: true } }))?.email ??
      null)
    : null;
const firstAdmin = async (db: Db, companyId: string) =>
  (
    await db.user.findFirst({
      where: { companyId, active: true, role: 'ADMIN' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { email: true },
    })
  )?.email ?? null;

/** The Reply-To of a client email when it is sent, or null for messages that are not client emails. */
export async function replyToAddress(db: Db, event: { id: string; companyId: string; type: string; payload: unknown }) {
  const mapped = clientEmailTypes[event.type];
  if (mapped === undefined) return null;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const itemType = mapped === 'LOOKUP' ? await lookupType(db, event) : mapped;
  // Who sent it: recorded on the email (or on the follow-up); automatic emails have no sender.
  const senderId =
    event.type === 'job.follow_up'
      ? ((await db.jobFollowUp.findFirst({ where: { outboxId: event.id }, select: { sentById: true } }))?.sentById ??
        null)
      : typeof payload.senderId === 'string'
        ? payload.senderId
        : null;
  const override = replyChoiceInput.safeParse(payload.replyTo);
  const row =
    !override.success && itemType
      ? await db.emailReplyTo.findUnique({ where: { companyId_itemType: { companyId: event.companyId, itemType } } })
      : null;
  const choice: ReplyChoice = override.success
    ? override.data
    : row
      ? { target: row.target as 'COMPANY' | 'USER', ...(row.userId ? { userId: row.userId } : {}) }
      : { target: 'SENDER' };
  const company = await db.company.findUniqueOrThrow({ where: { id: event.companyId }, select: { email: true } });
  const chosen =
    choice.target === 'USER'
      ? await activeEmail(db, event.companyId, choice.userId)
      : choice.target === 'COMPANY'
        ? company.email
        : null;
  return (
    chosen ??
    (await activeEmail(db, event.companyId, senderId)) ??
    company.email ??
    (await firstAdmin(db, event.companyId))
  );
}

/**
 * Who gets a type's staff notices (new requests, quote approvals and change requests, job follow-up feedback): the
 * chosen team member while active; the company email when replies go there; otherwise every active administrator.
 * When replies go to each email's sender there is no one reply-to person, so the administrators get them.
 */
export async function noticeRecipients(db: Db, companyId: string, itemType: ReplyItemType) {
  const row = await db.emailReplyTo.findUnique({ where: { companyId_itemType: { companyId, itemType } } });
  if (row?.target === 'USER') {
    const user = await db.user.findFirst({
      where: { id: row.userId!, companyId },
      select: { email: true, role: true, active: true, permissions: true },
    });
    if (user && mayReceiveReplies(user, itemType)) return [user.email];
  }
  if (row?.target === 'COMPANY') {
    const company = await db.company.findUniqueOrThrow({ where: { id: companyId }, select: { email: true } });
    if (company.email) return [company.email];
  }
  return (
    await db.user.findMany({
      where: { companyId, active: true, role: 'ADMIN' },
      select: { email: true },
      orderBy: { email: 'asc' },
    })
  ).map((user) => user.email);
}

/**
 * The legacy quote reply setting (migration 020) means the Quotes and Requests reply-to; setting it keeps both, and
 * the Quotes choice keeps it, so older clients of `PATCH /settings` behave as before.
 */
export async function setLegacyQuoteReplies(tx: Prisma.TransactionClient, actor: Actor, userId: string | null) {
  for (const itemType of ['QUOTES', 'REQUESTS'] as const) {
    if (userId)
      await tx.emailReplyTo.upsert({
        where: { companyId_itemType: { companyId: actor.companyId, itemType } },
        create: { companyId: actor.companyId, itemType, target: 'USER', userId, updatedById: actor.id },
        update: { target: 'USER', userId, updatedById: actor.id, updatedAt: new Date() },
      });
    else await tx.emailReplyTo.deleteMany({ where: { companyId: actor.companyId, itemType } });
  }
}

/** Each type's choice, the company email and the team members who may be chosen for it. */
export async function replyToSettings(db: Db, companyId: string, canManage: boolean) {
  const [rows, company, team] = await Promise.all([
    db.emailReplyTo.findMany({ where: { companyId } }),
    db.company.findUniqueOrThrow({ where: { id: companyId }, select: { email: true } }),
    db.user.findMany({
      where: { companyId, active: true, role: { in: ['ADMIN', 'OFFICE'] } },
      select: { id: true, name: true, email: true, role: true, active: true, permissions: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const names = new Map(team.map((user) => [user.id, user.name]));
  return {
    companyEmail: company.email,
    canManage,
    items: replyItemTypes.map((itemType) => {
      const row = rows.find((candidate) => candidate.itemType === itemType);
      return {
        itemType,
        target: row?.target ?? 'SENDER',
        userId: row?.userId ?? null,
        userName: row?.userId ? (names.get(row.userId) ?? null) : null,
        choices: team
          .filter((user) => mayReceiveReplies(user, itemType))
          .map((user) => ({ id: user.id, name: user.name, email: user.email })),
      };
    }),
  };
}

@ApiTags('Email templates')
@Controller('email-reply-to')
export class EmailReplyToController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest) {
    office(req.actor);
    return replyToSettings(this.db, req.actor.companyId, req.actor.role === 'ADMIN');
  }

  @Put(':itemType') async save(@Req() req: AuthRequest, @Param('itemType') raw: string, @Body() body: unknown) {
    admin(req.actor);
    const itemType = parse(itemParam, raw);
    const choice = parse(replyChoiceInput, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      await checkReplyChoice(tx, companyId, itemType, choice);
      if (
        choice.target === 'COMPANY' &&
        !(await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { email: true } })).email
      )
        throw new BadRequestException('Add the company email in the company profile first');
      const before = await tx.emailReplyTo.findUnique({ where: { companyId_itemType: { companyId, itemType } } });
      if (choice.target === 'SENDER') await tx.emailReplyTo.deleteMany({ where: { companyId, itemType } });
      else
        await tx.emailReplyTo.upsert({
          where: { companyId_itemType: { companyId, itemType } },
          create: {
            companyId,
            itemType,
            target: choice.target,
            userId: choice.userId ?? null,
            updatedById: req.actor.id,
          },
          update: {
            target: choice.target,
            userId: choice.userId ?? null,
            updatedById: req.actor.id,
            updatedAt: new Date(),
          },
        });
      // The legacy "Quote replies go to" follows the Quotes choice.
      if (itemType === 'QUOTES')
        await tx.company.update({
          where: { id: companyId },
          data: { quoteReplyUserId: choice.target === 'USER' ? choice.userId! : null },
        });
      await record(tx, req.actor, 'company.email_reply_to_updated', 'company', companyId, {
        itemType,
        before: before ? { target: before.target, userId: before.userId } : { target: 'SENDER' },
        after: choice,
      });
      return replyToSettings(tx, companyId, true);
    });
  }
}
