import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { enqueue, record } from '../common/prisma';
import { parse } from '../common/validation';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { clientPaymentInput, planAllocations, sameRequest } from './client-payment-policy';
import { paidStatus } from './deposit-policy';

type Tx = Prisma.TransactionClient;
export const clientPaymentSelect = {
  id: true,
  clientId: true,
  amountCents: true,
  method: true,
  reference: true,
  createdAt: true,
  recordedBy: { select: { id: true, name: true } },
  payments: {
    select: { id: true, invoiceId: true, amountCents: true, invoice: { select: { number: true, title: true } } },
    orderBy: { invoice: { number: 'asc' } },
  },
} satisfies Prisma.ClientPaymentSelect;
export type ClientPaymentRow = Prisma.ClientPaymentGetPayload<{ select: typeof clientPaymentSelect }>;
export const clientPaymentView = (row: ClientPaymentRow) => ({
  id: row.id,
  amountCents: row.amountCents,
  method: row.method,
  reference: row.reference,
  createdAt: row.createdAt,
  recordedBy: row.recordedBy,
  allocations: row.payments.map((payment) => ({
    paymentId: payment.id,
    invoiceId: payment.invoiceId,
    invoiceNumber: payment.invoice.number,
    invoiceTitle: payment.invoice.title,
    amountCents: payment.amountCents,
  })),
});

/**
 * Records one offline payment for several invoices of a client. Each allocation becomes an invoice payment
 * linked to the client payment; balances, statuses and payment reminders update as for single payments. A retry with
 * the same key returns the first payment; the same key with other details is refused.
 */
export async function recordClientPayment(tx: Tx, actor: Actor, clientId: string, body: unknown) {
  const input = parse(clientPaymentInput, body);
  const client = await tx.client.findFirst({
    where: { id: clientId, companyId: actor.companyId },
    select: { id: true },
  });
  if (!client) throw new NotFoundException('Client not found');
  const existing = await tx.clientPayment.findUnique({
    where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
    select: clientPaymentSelect,
  });
  if (existing) {
    if (!sameRequest({ ...existing, allocations: existing.payments }, clientId, input))
      throw new ConflictException('Idempotency key already used with different payment details');
    return { clientPayment: clientPaymentView(existing), replayed: true };
  }
  if (
    await tx.payment.findUnique({
      where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
    })
  )
    throw new ConflictException('Idempotency key already used with different payment details');
  const invoices = await tx.invoice.findMany({
    where: { companyId: actor.companyId, id: { in: input.allocations.map((row) => row.invoiceId) } },
    select: { id: true, number: true, clientId: true, status: true, totalCents: true, paidCents: true },
  });
  let amountCents: number;
  try {
    amountCents = planAllocations(clientId, invoices, input.allocations);
  } catch (error) {
    throw new BadRequestException((error as Error).message);
  }
  const header = await tx.clientPayment.create({
    data: {
      companyId: actor.companyId,
      clientId,
      amountCents,
      method: input.method,
      reference: input.reference ?? null,
      idempotencyKey: input.idempotencyKey,
      recordedById: actor.id,
    },
  });
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  for (const allocation of input.allocations) {
    const invoice = byId.get(allocation.invoiceId)!;
    await tx.payment.create({
      data: {
        companyId: actor.companyId,
        invoiceId: invoice.id,
        amountCents: allocation.amountCents,
        method: input.method,
        reference: input.reference ?? null,
        idempotencyKey: `client-payment:${header.id}:${invoice.id}`,
        clientPaymentId: header.id,
      },
    });
    const paidCents = invoice.paidCents + allocation.amountCents,
      status = paidStatus(invoice.status, invoice.totalCents, paidCents);
    await tx.invoice.update({ where: { id: invoice.id }, data: { paidCents, status } });
    if (status === 'PAID')
      await cancelDocumentReminders(tx, actor.companyId, 'INVOICE', invoice.id, 'DOCUMENT_INELIGIBLE');
  }
  await record(tx, actor, 'client_payment.recorded', 'client', clientId, {
    clientPaymentId: header.id,
    amountCents,
    method: input.method,
    allocations: input.allocations,
  });
  await enqueue(tx, actor.companyId, 'client_payment.receipt_requested', {
    clientPaymentId: header.id,
    senderId: actor.id,
  });
  const saved = await tx.clientPayment.findUniqueOrThrow({ where: { id: header.id }, select: clientPaymentSelect });
  return { clientPayment: clientPaymentView(saved), replayed: false };
}

/** Recent client payments for the billing history, newest first. */
export async function clientPayments(tx: Tx, companyId: string, clientId: string) {
  const rows = await tx.clientPayment.findMany({
    where: { companyId, clientId },
    select: clientPaymentSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 100,
  });
  return rows.map(clientPaymentView);
}
