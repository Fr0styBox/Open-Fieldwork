import { checkReplyChoice } from '../communications/email-reply-to';
import { copyPayload } from '../communications/email-copy';
import { chooseRecipients, recipientPayload } from '../communications/recipient-choice';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Actor, office } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { billingRecipientsForProperties, excludedBillingRecipientsForProperties } from '../crm/contact-policy';
import { DocumentsService } from '../documents/documents.service';
import { EmailAttachmentsService } from '../documents/email-attachments';
import { UnsupportedDocumentTextError } from '../documents/pdf-renderer';
import { AddressDoesNotFitError } from '../documents/print-outputs';
import { deliveryPrintFile } from './delivery-print';
import { previewFingerprint } from '../invoicing/invoicing-billing';
import { json, Tx } from '../invoicing/invoicing-hooks';
import { localDate, localMidnight } from '../time/time-policy';
import { invoicePropertyScope, invoiceScopeSelect } from './billing-ledger';
import {
  deliveryCreateSchema,
  DeliveryGroup,
  DeliveryInput,
  deliveryInputSchema,
  deliveryGroup,
  deliveryLimits,
  deliveryOptionsSchema,
  labelLines,
  planDelivery,
} from './delivery-policy';
import { issueDraftInvoice, queueInvoiceSend } from './invoice-issue';

const clientSelect = (companyId: string) => ({
  id: true,
  name: true,
  email: true,
  billingAddress: true,
  updatedAt: true,
  contacts: {
    where: { companyId },
    select: {
      id: true,
      name: true,
      email: true,
      active: true,
      isBillingContact: true,
      updatedAt: true,
      properties: { select: { propertyId: true } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
});
const groupOrder: DeliveryGroup[] = ['DRAFT', 'AWAITING_PAYMENT', 'PAST_DUE'];
const byClientThenNumber = (
  a: { number: number; client: { name: string } },
  b: { number: number; client: { name: string } },
) => a.client.name.localeCompare(b.client.name, 'en', { sensitivity: 'base' }) || a.number - b.number;
const canonical = (input: DeliveryInput) => ({ ...input, invoiceIds: [...input.invoiceIds].sort() });
type ResultItem = {
  position: number;
  invoiceId: string;
  number: number;
  clientId: string;
  clientName: string;
  statusBefore: string;
  statusAfter: string;
  outcome: 'ISSUED_AND_QUEUED' | 'QUEUED' | 'PRINTED' | 'SKIPPED';
  reason: string | null;
  outboxEventId: string | null;
  labelAddress: string[] | null;
  remindersStarted: boolean;
};

@Injectable()
export class DeliveryService {
  constructor(
    private readonly db: PrismaService,
    private readonly documents: DocumentsService,
    private readonly attachments: EmailAttachmentsService,
  ) {}

  /** Note files go with an email of one invoice, within 10 MB together with the PDF. */
  private async files(actor: Actor, input: DeliveryInput) {
    // A changed message, like files, belongs to one invoice's email.
    if (input.method === 'EMAIL' && input.message && input.invoiceIds.length !== 1)
      throw new BadRequestException('A changed message can be sent when one invoice is emailed');
    if (input.method === 'EMAIL' && input.message && input.template)
      throw new BadRequestException('Change the message or the template for this delivery, not both');
    if (input.method === 'EMAIL' && input.replyTo && input.invoiceIds.length !== 1)
      throw new BadRequestException('Replies can be redirected when one invoice is emailed');
    // One email, one copy.
    if (input.method === 'EMAIL' && input.copyToSender && input.invoiceIds.length !== 1)
      throw new BadRequestException('A copy can be sent to you when one invoice is emailed');
    // Recipients are chosen for one email.
    if (input.method === 'EMAIL' && input.recipients && input.invoiceIds.length !== 1)
      throw new BadRequestException('Recipients can be chosen when one invoice is emailed');
    if (input.method !== 'EMAIL' || !input.attachmentIds?.length) return [];
    if (input.invoiceIds.length !== 1)
      throw new BadRequestException('Files from notes can be attached when one invoice is emailed');
    return this.attachments.check(actor, 'INVOICE', input.invoiceIds[0], input.attachPdf, input.attachmentIds);
  }

  private async clock(tx: Tx, companyId: string) {
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
    const today = localDate(new Date(), company.timeZone);
    return { timeZone: company.timeZone, today, todayStart: localMidnight(today, company.timeZone) };
  }

  /** Deliverable invoices grouped for the batch delivery picker; each group lists at most 100 with its full count. */
  async options(actor: Actor, query: unknown) {
    office(actor);
    const input = parse(deliveryOptionsSchema, query);
    return this.db.$transaction(
      async (tx) => {
        const clock = await this.clock(tx, actor.companyId),
          search = input.search;
        const where: Prisma.InvoiceWhereInput = {
          companyId: actor.companyId,
          status: {
            in: input.method === 'PRINT' ? ['ISSUED', 'PARTIALLY_PAID'] : ['DRAFT', 'ISSUED', 'PARTIALLY_PAID'],
          },
          ...(search
            ? {
                OR: [
                  { title: { contains: search, mode: 'insensitive' } },
                  { client: { name: { contains: search, mode: 'insensitive' } } },
                  ...(/^\d+$/.test(search) && Number(search) <= 2147483647 ? [{ number: Number(search) }] : []),
                ],
              }
            : {}),
        };
        const found = await tx.invoice.findMany({
          where,
          orderBy: [{ number: 'desc' }, { id: 'asc' }],
          take: deliveryLimits.candidates + 1,
          select: {
            id: true,
            number: true,
            status: true,
            title: true,
            totalCents: true,
            paidCents: true,
            dueAt: true,
            issuedAt: true,
            client: { select: { id: true, name: true } },
          },
        });
        const rows = found.slice(0, deliveryLimits.candidates);
        const latest = await tx.invoiceDeliveryItem.findMany({
          where: {
            companyId: actor.companyId,
            invoiceId: { in: rows.map((row) => row.id) },
            outcome: { not: 'SKIPPED' },
          },
          orderBy: [{ invoiceId: 'asc' }, { createdAt: 'desc' }],
          distinct: ['invoiceId'],
          select: { invoiceId: true, method: true, outcome: true, createdAt: true },
        });
        const groups = new Map<DeliveryGroup, unknown[]>(groupOrder.map((group) => [group, []]));
        for (const row of rows) {
          const group = deliveryGroup(row, clock.todayStart);
          if (!group || (input.method === 'PRINT' && group === 'DRAFT')) continue;
          const last = latest.find((item) => item.invoiceId === row.id);
          groups.get(group)!.push({
            id: row.id,
            number: row.number,
            title: row.title,
            status: row.status,
            group,
            client: row.client,
            totalCents: row.totalCents,
            balanceCents: row.totalCents - row.paidCents,
            dueAt: row.dueAt,
            issuedAt: row.issuedAt,
            lastDelivery: last ? { method: last.method, outcome: last.outcome, createdAt: last.createdAt } : null,
          });
        }
        return {
          method: input.method,
          groups: groupOrder
            .filter((group) => input.method === 'EMAIL' || group !== 'DRAFT')
            .map((group) => ({
              group,
              total: groups.get(group)!.length,
              items: groups.get(group)!.slice(0, deliveryLimits.groupItems),
            })),
          truncated: found.length > deliveryLimits.candidates,
          today: clock.today,
          companyTimeZone: clock.timeZone,
          limits: { invoices: deliveryLimits.invoices },
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async preview(actor: Actor, body: unknown) {
    office(actor);
    const input = parse(deliveryInputSchema, body);
    const files = await this.files(actor, input);
    return this.db.$transaction(
      async (tx) => ({ ...(await this.prepare(tx, actor, input)).view, attachments: files }),
      { isolationLevel: 'RepeatableRead', timeout: 10000 },
    );
  }

  private async prepare(tx: Tx, actor: Actor, input: DeliveryInput) {
    const clock = await this.clock(tx, actor.companyId);
    const rows = await tx.invoice.findMany({
      where: { companyId: actor.companyId, id: { in: input.invoiceIds } },
      select: {
        id: true,
        number: true,
        status: true,
        totalCents: true,
        paidCents: true,
        dueAt: true,
        updatedAt: true,
        clientId: true,
        ...invoiceScopeSelect,
        client: { select: clientSelect(actor.companyId) },
      },
    });
    if (rows.length !== input.invoiceIds.length) throw new NotFoundException('Invoice not found');
    rows.sort(byClientThenNumber);
    // An invoice without a current reminder episode (marked as sent, or legacy) starts reminders with its first email.
    const episodes = new Set(
      (
        await tx.reminderEpisode.findMany({
          where: { companyId: actor.companyId, invoiceId: { in: input.invoiceIds }, supersededAt: null },
          select: { invoiceId: true },
        })
      ).map((row) => row.invoiceId),
    );
    const items = rows.map((row) => {
      const group = deliveryGroup(row, clock.todayStart),
        scope = invoicePropertyScope(row);
      // The people left out of one invoice's email and the addresses added to it.
      const chosen = chooseRecipients(
        input.method === 'EMAIL' ? billingRecipientsForProperties(row.client, scope) : [],
        input.method === 'EMAIL' ? input.recipients : null,
      );
      const recipients = chosen.kept;
      const plan = planDelivery(input.method, group, recipients.length + chosen.others.length);
      return {
        invoiceId: row.id,
        number: row.number,
        client: { id: row.client.id, name: row.client.name },
        statusBefore: row.status,
        group,
        totalCents: row.totalCents,
        balanceCents: row.totalCents - row.paidCents,
        dueAt: row.dueAt,
        outcome: plan.outcome,
        reason: plan.reason,
        startsReminders: plan.outcome === 'ISSUE_AND_EMAIL' || (plan.outcome === 'EMAIL' && !episodes.has(row.id)),
        recipients,
        otherAddresses: chosen.others,
        leftOut: chosen.leaveOut,
        excludedRecipients: input.method === 'EMAIL' ? excludedBillingRecipientsForProperties(row.client, scope) : [],
        labelAddress: plan.outcome === 'PRINT' ? labelLines(row.client) : null,
      };
    });
    const count = (outcome: string) => items.filter((item) => item.outcome === outcome).length;
    const labelClients = [
      ...new Set(items.filter((item) => item.outcome === 'PRINT' && item.labelAddress).map((item) => item.client.id)),
    ];
    const missing = [
      ...new Set(items.filter((item) => item.outcome === 'PRINT' && !item.labelAddress).map((item) => item.client.id)),
    ];
    const summary = {
      issueAndEmail: count('ISSUE_AND_EMAIL'),
      email: count('EMAIL'),
      remindersStarted: items.filter((item) => item.outcome === 'EMAIL' && item.startsReminders).length,
      print: count('PRINT'),
      skip: count('SKIP'),
      labels: labelClients.length,
      labelsMissing: missing.length,
    };
    const eligible = items.some((item) => item.outcome !== 'SKIP');
    const reasons = eligible
      ? []
      : [{ code: 'NOTHING_TO_DELIVER', message: 'None of the selected invoices can be delivered this way' }];
    const facts = rows.map((row) => ({
      id: row.id,
      updatedAt: row.updatedAt,
      client: row.client.updatedAt,
      contacts: row.client.contacts.map((contact) => [contact.id, contact.updatedAt]),
    }));
    const options =
      input.method === 'EMAIL'
        ? { attachPdf: input.attachPdf, labelFormat: null }
        : { attachPdf: false, labelFormat: input.labelFormat };
    const previewToken = eligible
      ? previewFingerprint({ input: canonical(input), timeZone: clock.timeZone, today: clock.today, items, facts })
      : null;
    return {
      view: {
        eligible,
        reasons,
        previewToken,
        method: input.method,
        ...options,
        items,
        summary,
        today: clock.today,
        companyTimeZone: clock.timeZone,
        limits: { invoices: deliveryLimits.invoices },
      },
      rows,
    };
  }

  /** One serializable run: issue selected drafts, queue local sends, record print and skip outcomes, store the result. */
  async create(actor: Actor, body: unknown) {
    office(actor);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Expected an object');
    const { previewToken, idempotencyKey, ...raw } = body as Record<string, unknown>;
    const parsed = parse(deliveryCreateSchema, { input: raw, previewToken, idempotencyKey }),
      input = parsed.input;
    const fingerprint = previewFingerprint({
      actorId: actor.id,
      input: canonical(input),
      previewToken: parsed.previewToken,
    });
    const files = await this.files(actor, input),
      attachmentIds = files.map((file) => file.id);
    // Recorded with the email, so the activity log shows which internal files went to the client.
    const message = input.method === 'EMAIL' && input.message ? input.message : null;
    // The edited template for every email of the run, filled per invoice at send time.
    const template = input.method === 'EMAIL' && input.template ? input.template : null;
    // The reply-to chosen on the send screen, and who sent it.
    const replyTo = input.method === 'EMAIL' && input.replyTo ? input.replyTo : null;
    if (replyTo) await checkReplyChoice(this.db, actor.companyId, 'INVOICES', replyTo);
    const copy = copyPayload(input.method === 'EMAIL' && input.copyToSender, actor.id);
    const sent = {
      ...(files.length ? { attachments: files.map((file) => ({ id: file.id, fileName: file.fileName })) } : {}),
      ...(message ? { messageEdited: true } : {}),
      ...(template ? { templateEdited: true } : {}),
      ...(copy.copyToId ? { copyToSender: true } : {}),
      ...(input.method === 'EMAIL' && input.recipients?.leaveOut?.length
        ? { leftOut: input.recipients.leaveOut.map((email) => email.toLowerCase()) }
        : {}),
      ...(input.method === 'EMAIL' && input.recipients?.others?.length ? { added: input.recipients.others } : {}),
    };
    return this.db.serial(async (tx) => {
      const prior = await tx.invoiceDelivery.findUnique({
        where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: parsed.idempotencyKey } },
      });
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new ConflictException('Delivery retry key already used for different input');
        return prior.result;
      }
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "Invoice" WHERE "companyId" = ${actor.companyId} AND id IN (${Prisma.join([...input.invoiceIds].sort())}) ORDER BY id FOR UPDATE`,
      );
      const { view, rows } = await this.prepare(tx, actor, input);
      if (!view.eligible || view.previewToken !== parsed.previewToken)
        throw new ConflictException({ message: 'Delivery preview changed; preview again', reasons: view.reasons });
      const deliveryId = `dlv${randomUUID().replace(/-/g, '')}`,
        createdAt = new Date(),
        attachPdf = input.method === 'EMAIL' && input.attachPdf;
      const items: ResultItem[] = [];
      for (const [position, item] of view.items.entries()) {
        const row = rows.find((candidate) => candidate.id === item.invoiceId)!;
        const chosen = recipientPayload({ leaveOut: item.leftOut, others: item.otherAddresses });
        const base = {
          position,
          invoiceId: item.invoiceId,
          number: item.number,
          clientId: item.client.id,
          clientName: item.client.name,
          statusBefore: item.statusBefore,
          labelAddress: item.labelAddress,
          remindersStarted: item.startsReminders,
        };
        if (item.outcome === 'ISSUE_AND_EMAIL') {
          const { result, event } = await issueDraftInvoice(
            tx,
            actor,
            row,
            { deliveryId, ...sent },
            {
              deliveryId,
              attachPdf,
              ...(attachmentIds.length ? { attachmentIds } : {}),
              ...(message ? { message } : {}),
              ...(template ? { messageTemplate: template } : {}),
              ...(replyTo ? { replyTo } : {}),
              ...copy,
              ...chosen,
            },
          );
          await this.attachments.markSent(tx, actor.companyId, attachmentIds, createdAt);
          items.push({
            ...base,
            statusAfter: result.status,
            outcome: 'ISSUED_AND_QUEUED',
            reason: null,
            outboxEventId: event.id,
          });
        } else if (item.outcome === 'EMAIL') {
          const event = await queueInvoiceSend(tx, actor.companyId, item.invoiceId, createdAt, item.startsReminders, {
            deliveryId,
            attachPdf,
            senderId: actor.id,
            ...(attachmentIds.length ? { attachmentIds } : {}),
            ...(message ? { message } : {}),
            ...(template ? { messageTemplate: template } : {}),
            ...(replyTo ? { replyTo } : {}),
            ...copy,
            ...chosen,
          });
          await this.attachments.markSent(tx, actor.companyId, attachmentIds, createdAt);
          await record(tx, actor, 'invoice.delivery_queued', 'invoice', item.invoiceId, {
            deliveryId,
            outboxEventId: event.id,
            remindersStarted: item.startsReminders,
            ...sent,
          });
          items.push({
            ...base,
            statusAfter: item.statusBefore,
            outcome: 'QUEUED',
            reason: null,
            outboxEventId: event.id,
          });
        } else if (item.outcome === 'PRINT') {
          await record(tx, actor, 'invoice.delivery_printed', 'invoice', item.invoiceId, { deliveryId });
          items.push({
            ...base,
            statusAfter: item.statusBefore,
            outcome: 'PRINTED',
            reason: null,
            outboxEventId: null,
          });
        } else
          items.push({
            ...base,
            statusAfter: item.statusBefore,
            outcome: 'SKIPPED',
            reason: item.reason,
            outboxEventId: null,
          });
      }
      const summary = {
        issuedAndQueued: items.filter((item) => item.outcome === 'ISSUED_AND_QUEUED').length,
        queued: items.filter((item) => item.outcome === 'QUEUED').length,
        printed: items.filter((item) => item.outcome === 'PRINTED').length,
        skipped: items.filter((item) => item.outcome === 'SKIPPED').length,
        labels: view.summary.labels,
      };
      const result = {
        deliveryId,
        createdAt: createdAt.toISOString(),
        method: input.method,
        attachPdf,
        labelFormat: view.labelFormat,
        items,
        summary,
        downloads:
          input.method === 'PRINT'
            ? {
                invoices: `invoice-deliveries/${deliveryId}/print/invoices`,
                labels: summary.labels ? `invoice-deliveries/${deliveryId}/print/labels` : null,
              }
            : null,
      };
      await tx.invoiceDelivery.create({
        data: {
          id: deliveryId,
          companyId: actor.companyId,
          actorId: actor.id,
          method: input.method,
          attachPdf,
          labelFormat: view.labelFormat,
          idempotencyKey: parsed.idempotencyKey,
          fingerprint,
          result: json(result),
          createdAt,
        },
      });
      await tx.invoiceDeliveryItem.createMany({
        data: items.map((item) => ({
          companyId: actor.companyId,
          deliveryId,
          method: input.method,
          invoiceId: item.invoiceId,
          clientId: item.clientId,
          position: item.position,
          statusBefore: item.statusBefore,
          outcome: item.outcome,
          reason: item.reason,
          outboxEventId: item.outboxEventId,
          createdAt,
        })),
      });
      await record(tx, actor, 'invoiceDelivery.created', 'invoiceDelivery', deliveryId, {
        method: input.method,
        ...summary,
      });
      return result;
    });
  }

  async get(actor: Actor, deliveryId: string) {
    office(actor);
    const delivery = await this.db.invoiceDelivery.findFirst({
      where: { id: deliveryId, companyId: actor.companyId },
      select: { result: true },
    });
    if (!delivery) throw new NotFoundException('Delivery not found');
    return delivery.result;
  }

  /** Print files render on demand: invoices show their current state; labels use the addresses reviewed at creation. */
  async printable(actor: Actor, deliveryId: string, kind: 'invoices' | 'labels') {
    office(actor);
    try {
      const { buffer, filename } = await deliveryPrintFile(this.db, this.documents, actor.companyId, deliveryId, kind);
      return { buffer, filename };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError || error instanceof AddressDoesNotFitError)
        throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }

  /**
   * The print files by email to the person who asks, composed when the email is sent (local mailbox only). The
   * downloads stay available.
   */
  async emailPrintFiles(actor: Actor, deliveryId: string, body: unknown) {
    office(actor);
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const delivery = await tx.invoiceDelivery.findFirst({
        where: { id: deliveryId, companyId: actor.companyId },
        select: { method: true },
      });
      if (!delivery) throw new NotFoundException('Delivery not found');
      if (delivery.method !== 'PRINT') throw new ConflictException('Only print deliveries have printable files');
      const user = await tx.user.findFirst({
        where: { id: actor.id, companyId: actor.companyId, active: true },
        select: { email: true },
      });
      if (!user?.email) throw new ConflictException('Your account has no email address');
      const event = await enqueue(tx, actor.companyId, 'invoice.print_files', { deliveryId, userId: actor.id });
      await record(tx, actor, 'invoice.delivery_print_emailed', 'invoiceDelivery', deliveryId, { eventId: event.id });
      return { queued: true, to: user.email, eventId: event.id };
    });
  }
}
