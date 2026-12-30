import { Prisma, ReminderEpisode, ReminderOccurrence, ReminderSettings } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import { billingRecipientsForProperties } from '../crm/contact-policy';
import { invoicePropertyScope, invoiceScopeSelect } from '../finance/billing-ledger';
import { defaultReminderRules, dueForRule, ReminderKind, ReminderRules } from './reminder-policy';
import { DELIVERED_STATUSES } from '../communications/delivery-status';

export type Tx = Prisma.TransactionClient;
export const reminderJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export const reminderClientSelect = (companyId: string) =>
  ({
    name: true,
    firstName: true,
    email: true,
    companyId: true,
    quoteFollowupsEnabled: true,
    invoiceRemindersEnabled: true,
    contacts: {
      where: { companyId },
      select: {
        id: true,
        name: true,
        email: true,
        active: true,
        isBillingContact: true,
        quoteFollowupsEnabled: true,
        invoiceRemindersEnabled: true,
        properties: { select: { propertyId: true } },
      },
      orderBy: { createdAt: 'asc' as const },
    },
  }) as const;
export async function reminderDocument(tx: Tx, companyId: string, kind: ReminderKind, documentId: string) {
  // The title, the sent date and the company phone fill the added follow-up variables.
  const select = {
    id: true,
    number: true,
    title: true,
    clientId: true,
    propertyId: true,
    status: true,
    totalCents: true,
    dueAt: true,
    client: { select: reminderClientSelect(companyId) },
    company: { select: { name: true, currency: true, timeZone: true, phone: true } },
  } as const;
  if (kind === 'QUOTE') {
    const quote = await tx.quote.findFirst({
      where: { id: documentId, companyId, client: { companyId } },
      select: { ...select, sentAt: true },
    });
    return quote ? { ...quote, kind, paidCents: 0, followUpClosed: false, propertyScope: [quote.propertyId] } : null;
  }
  // An open collection follow-up closure suppresses the invoice's collection reminders.
  const invoice = await tx.invoice.findFirst({
    where: { id: documentId, companyId, client: { companyId } },
    select: {
      ...select,
      ...invoiceScopeSelect,
      paidCents: true,
      issuedAt: true,
      collectionClosures: { where: { reopenedAt: null }, select: { id: true }, take: 1 },
    },
  });
  if (!invoice) return null;
  const { sourceJobs: _, pricingMode: __, collectionClosures, ...document } = invoice;
  return {
    ...document,
    kind,
    followUpClosed: collectionClosures.length > 0,
    propertyScope: invoicePropertyScope(invoice),
  };
}
export async function ensureReminderSettings(tx: Tx, companyId: string) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  return tx.reminderSettings.upsert({
    where: { companyId },
    update: {},
    create: { companyId, timeZone: company.timeZone, rules: reminderJson(defaultReminderRules()) },
  });
}
export async function reminderInFlight(tx: Tx, occurrence: { id: string; outboxId: string | null }, now: Date) {
  if (!occurrence.outboxId) return false;
  const event = await tx.outboxEvent.findFirst({
    where: { id: occurrence.outboxId, status: 'PROCESSING', leaseUntil: { gt: now } },
    select: { leaseToken: true },
  });
  return (
    !!event?.leaseToken &&
    !!(await tx.reminderAttempt.findFirst({
      where: { occurrenceId: occurrence.id, leaseToken: event.leaseToken, result: 'AUTHORIZED' },
      select: { id: true },
    }))
  );
}
export async function cancelReminderOccurrence(
  tx: Tx,
  occurrence: ReminderOccurrence,
  reason: string,
  now: Date,
  userCanceled = false,
) {
  if (occurrence.deliveredAt || (await reminderInFlight(tx, occurrence, now))) return false;
  if (occurrence.outboxId)
    await tx.outboxEvent.updateMany({
      where: { id: occurrence.outboxId, status: { notIn: [...DELIVERED_STATUSES] } },
      data: { status: 'CANCELED', lastError: reason, processedAt: now, leaseToken: null, leaseUntil: null },
    });
  await tx.reminderOccurrence.update({
    where: { id: occurrence.id },
    data: {
      state: 'CANCELED',
      reason,
      userCanceled: userCanceled || occurrence.userCanceled,
      version: { increment: 1 },
    },
  });
  return true;
}
export async function cancelDocumentReminders(
  tx: Tx,
  companyId: string,
  kind: ReminderKind,
  documentId: string,
  reason: string,
  now = new Date(),
) {
  const rows = await tx.reminderOccurrence.findMany({
    where: {
      companyId,
      deliveredAt: null,
      episode: { companyId, ...(kind === 'QUOTE' ? { quoteId: documentId } : { invoiceId: documentId }) },
      state: { notIn: ['CANCELED', 'SKIPPED', ...DELIVERED_STATUSES] },
    },
  });
  for (const row of rows) await cancelReminderOccurrence(tx, row, reason, now);
}
export async function reconcileReminderEpisode(
  tx: Tx,
  episode: ReminderEpisode,
  settings: ReminderSettings,
  now: Date,
  initial = false,
) {
  const kind = episode.kind as ReminderKind,
    documentId = episode.quoteId ?? episode.invoiceId!;
  const document = await reminderDocument(tx, episode.companyId, kind, documentId);
  if (!document) return;
  const rules = settings.rules as unknown as ReminderRules;
  for (const rule of kind === 'QUOTE' ? rules.quoteRules : rules.invoiceRules) {
    const existing = await tx.reminderOccurrence.findUnique({
      where: { episodeId_slot: { episodeId: episode.id, slot: rule.slot } },
    });
    if (existing?.userCanceled || existing?.deliveredAt || (existing && (await reminderInFlight(tx, existing, now))))
      continue;
    if (existing?.outboxId)
      await tx.outboxEvent.updateMany({
        where: { id: existing.outboxId, status: { notIn: [...DELIVERED_STATUSES] } },
        data: {
          status: 'CANCELED',
          lastError: 'CONFIG_SUPERSEDED',
          processedAt: now,
          leaseToken: null,
          leaseUntil: null,
        },
      });
    const due = dueForRule({
      kind,
      anchorAt: episode.requestedAt,
      dueAt: document.dueAt,
      timeZone: settings.timeZone,
      rule,
    });
    const terminal =
      kind === 'QUOTE'
        ? document.status !== 'AWAITING_RESPONSE'
        : !['ISSUED', 'PARTIALLY_PAID'].includes(document.status) || document.totalCents <= document.paidCents;
    const reason = episode.supersededAt
      ? 'EPISODE_SUPERSEDED'
      : terminal
        ? 'DOCUMENT_INELIGIBLE'
        : document.followUpClosed
          ? 'FOLLOW_UP_CLOSED'
          : episode.paused
            ? 'EPISODE_PAUSED'
            : !rule.enabled
              ? 'AUTOMATION_DISABLED'
              : !due
                ? 'DUE_DATE_MISSING'
                : !initial && due.dueAt <= now
                  ? 'PAST_CONFIGURATION'
                  : null;
    const state =
      reason === 'PAST_CONFIGURATION' || reason === 'DUE_DATE_MISSING' ? 'SKIPPED' : reason ? 'CANCELED' : 'SCHEDULED';
    const data = {
      configVersion: settings.version,
      dueAt: due?.dueAt ?? episode.requestedAt,
      checkAfter: due?.dueAt ?? now,
      dueLocal: due?.dueLocal ?? 'Not scheduled',
      timeZone: settings.timeZone,
      rule: reminderJson(rule),
      state,
      reason,
      outboxId: null,
      version: existing ? { increment: 1 } : 1,
    };
    if (existing) await tx.reminderOccurrence.update({ where: { id: existing.id }, data });
    else
      await tx.reminderOccurrence.create({
        data: { ...data, version: 1, companyId: episode.companyId, episodeId: episode.id, slot: rule.slot },
      });
  }
}
/** Initial recipient evidence is captured in the same transaction as the new send. */
/** `leaveOut`, addresses the sender left out of this email (lower case), are not pinned. */
export async function captureReminderEpisode(
  tx: Tx,
  companyId: string,
  kind: ReminderKind,
  documentId: string,
  originalOutboxId: string,
  requestedAt: Date,
  leaveOut: readonly string[] = [],
) {
  const document = await reminderDocument(tx, companyId, kind, documentId);
  if (!document) throw new Error('Send document not found in company');
  const recipients = billingRecipientsForProperties(document.client, document.propertyScope).filter(
    (recipient) => !leaveOut.includes(recipient.email.toLowerCase()),
  );
  if (recipients.length > 100)
    throw new BadRequestException(
      'A document send supports at most 100 distinct billing recipients; update client contacts before sending',
    );
  const settings = await ensureReminderSettings(tx, companyId);
  const previous = await tx.reminderEpisode.findMany({
    where: {
      companyId,
      ...(kind === 'QUOTE' ? { quoteId: documentId } : { invoiceId: documentId }),
      supersededAt: null,
    },
  });
  for (const episode of previous) {
    await tx.reminderEpisode.update({
      where: { id: episode.id },
      data: { supersededAt: requestedAt, version: { increment: 1 } },
    });
    const rows = await tx.reminderOccurrence.findMany({ where: { episodeId: episode.id, deliveredAt: null } });
    for (const row of rows) await cancelReminderOccurrence(tx, row, 'EPISODE_SUPERSEDED', requestedAt);
  }
  const episode = await tx.reminderEpisode.create({
    data: {
      companyId,
      kind,
      ...(kind === 'QUOTE' ? { quoteId: documentId } : { invoiceId: documentId }),
      originalOutboxId,
      requestedAt,
      timeZone: settings.timeZone,
      originalRecipients: reminderJson(recipients),
    },
  });
  // The send keeps its own choices beside the episode.
  const original = await tx.outboxEvent.findUniqueOrThrow({
    where: { id: originalOutboxId },
    select: { payload: true },
  });
  const kept =
    original.payload && typeof original.payload === 'object' && !Array.isArray(original.payload)
      ? (original.payload as Record<string, unknown>)
      : {};
  await tx.outboxEvent.update({
    where: { id: originalOutboxId },
    data: {
      payload: reminderJson({
        ...kept,
        ...(kind === 'QUOTE' ? { quoteId: documentId } : { invoiceId: documentId }),
        episodeId: episode.id,
      }),
    },
  });
  await reconcileReminderEpisode(tx, episode, settings, requestedAt, true);
  return episode;
}
export async function invalidateReminderTimeZone(tx: Tx, companyId: string, timeZone: string) {
  const settings = await ensureReminderSettings(tx, companyId);
  await tx.reminderSettings.update({
    where: { companyId },
    data: {
      timeZone,
      version: { increment: 1 },
      reconcileVersion: settings.version + 1,
      reconcilePending: true,
      reconcileCursor: null,
    },
  });
}
