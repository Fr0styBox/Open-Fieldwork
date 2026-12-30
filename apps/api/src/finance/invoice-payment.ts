import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { enqueue, record } from '../common/prisma';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { invoiceDocumentInclude } from './billing-ledger';

type Tx = Prisma.TransactionClient;
export type PaymentInput = { amountCents: number; method: string; reference?: string | null; idempotencyKey: string };

/**
 * One payment on one invoice, the single rule for every way money is recorded against an invoice: an issued invoice
 * with a balance, never more than the balance, the paid amount and status updated together, an audit entry, a receipt
 * email for the client and payment reminders stopped once it is paid. Staff record offline payments with it (POST
 * /invoices/:id/payments); online payments use it when the provider confirms them. `actor.id` is null for the system
 * (a provider's confirmation).
 */
export async function recordInvoicePayment(
  tx: Tx,
  actor: { id: string | null; companyId: string },
  invoice: { id: string; status: string; totalCents: number; paidCents: number },
  input: PaymentInput,
) {
  if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
    throw new ConflictException('Payments require an issued invoice with an outstanding balance');
  if (input.amountCents > invoice.totalCents - invoice.paidCents)
    throw new BadRequestException('Payment exceeds outstanding balance');
  const payment = await tx.payment.create({
    data: {
      amountCents: input.amountCents,
      method: input.method,
      reference: input.reference ?? undefined,
      idempotencyKey: input.idempotencyKey,
      invoiceId: invoice.id,
      companyId: actor.companyId,
    },
  });
  const paidCents = invoice.paidCents + input.amountCents;
  const updated = await tx.invoice.update({
    where: { id: invoice.id },
    data: { paidCents, status: paidCents === invoice.totalCents ? 'PAID' : 'PARTIALLY_PAID' },
    include: { ...invoiceDocumentInclude, payments: true },
  });
  await record(tx, actor, 'payment.recorded', 'payment', payment.id, {
    invoiceId: invoice.id,
    amountCents: input.amountCents,
  });
  await enqueue(tx, actor.companyId, 'payment.receipt_requested', {
    paymentId: payment.id,
    invoiceId: invoice.id,
    ...(actor.id ? { senderId: actor.id } : {}),
  });
  if (updated.status === 'PAID')
    await cancelDocumentReminders(tx, actor.companyId, 'INVOICE', invoice.id, 'DOCUMENT_INELIGIBLE');
  return { payment, invoice: updated };
}
