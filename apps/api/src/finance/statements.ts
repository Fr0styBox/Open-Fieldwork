import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { parse } from '../common/validation';
import { localMidnight } from '../time/time-policy';
import { balanceWording, runningLines, selectPeriod, statementInput, type StatementEntry } from './statement-policy';
import { orderedLines, statementSettings } from './statement-settings';

type Tx = Prisma.TransactionClient;
const methodLabel: Record<string, string> = {
  CASH: 'cash',
  CHECK: 'check',
  BANK_TRANSFER: 'bank transfer',
  CARD: 'card',
  OTHER: 'other method',
};

/**
 * The client's account statement. Charges are issued, partly paid, paid and bad-debt invoices at their total (drafts
 * and voided invoices never charge the client). Credits are payments (a payment for several invoices appears once),
 * deposits received and bad-debt write-offs. A deposit's share reserved for a draft invoice is not credited until
 * that invoice is issued, so the closing balance equals the profile's signed balance. Refunds of payments are charges
 * on the day the money was returned; a deposit refunded to the client stays as a credit when received and is charged
 * back when refunded. A standing initial balance is a charge when it was set; a removed one never shows.
 */
export async function clientStatement(tx: Tx, companyId: string, clientId: string, query: unknown) {
  const input = parse(statementInput, query);
  const [company, client] = await Promise.all([
    tx.company
      .findUniqueOrThrow({
        where: { id: companyId },
        select: {
          name: true,
          email: true,
          phone: true,
          address: true,
          currency: true,
          timeZone: true,
          website: true,
          keepAddressPrivate: true,
          dateFormat: true,
          quoteAsEstimate: true,
        },
      })
      .then(({ keepAddressPrivate, address, ...company }) => ({
        ...company,
        address: keepAddressPrivate ? null : address,
      })), // A private address stays off statements
    tx.client.findFirst({
      where: { id: clientId, companyId },
      select: { id: true, name: true, email: true, phone: true, billingAddress: true },
    }),
  ]);
  if (!client) throw new NotFoundException('Client not found');
  // A statement names quotes the way the company refers to them.
  const quoteWord = company.quoteAsEstimate ? 'estimate' : 'quote';
  const [initialBalances, invoices, payments, clientPayments, deposits, refunds, refundedDeposits, depositRefunds] =
    await Promise.all([
      tx.clientInitialBalance.findMany({
        where: { companyId, clientId, removedAt: null },
        select: { id: true, amountCents: true, details: true, createdAt: true },
      }),
      tx.invoice.findMany({
        where: { companyId, clientId, status: { in: ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'BAD_DEBT'] } },
        select: {
          id: true,
          number: true,
          title: true,
          totalCents: true,
          issuedAt: true,
          createdAt: true,
          status: true,
          badDebtCents: true,
          badDebtAt: true,
        },
      }),
      tx.payment.findMany({
        where: { companyId, clientPaymentId: null, invoice: { clientId } },
        select: {
          id: true,
          amountCents: true,
          method: true,
          reference: true,
          createdAt: true,
          invoice: { select: { number: true } },
        },
      }),
      tx.clientPayment.findMany({
        where: { companyId, clientId },
        select: {
          id: true,
          amountCents: true,
          method: true,
          reference: true,
          createdAt: true,
          payments: { select: { invoice: { select: { number: true } } } },
        },
      }),
      tx.deposit.findMany({
        where: { companyId, clientId, voidedAt: null },
        select: {
          id: true,
          amountCents: true,
          method: true,
          reference: true,
          receivedAt: true,
          quote: { select: { number: true } },
          applications: {
            where: { releasedAt: null, invoice: { status: 'DRAFT' } },
            select: { amountCents: true, invoice: { select: { number: true } } },
          },
        },
      }),
      tx.paymentRefund.findMany({
        where: { companyId, invoice: { clientId } },
        select: {
          id: true,
          amountCents: true,
          method: true,
          reference: true,
          refundedAt: true,
          invoice: { select: { number: true } },
        },
      }),
      tx.deposit.findMany({
        where: { companyId, clientId, voidReason: 'REFUNDED' },
        select: {
          id: true,
          amountCents: true,
          method: true,
          reference: true,
          receivedAt: true,
          voidedAt: true,
          quote: { select: { number: true } },
        },
      }),
      // Part of a deposit's credit returned to the client.
      tx.depositRefund.findMany({
        where: { companyId, deposit: { clientId } },
        select: {
          id: true,
          amountCents: true,
          method: true,
          reference: true,
          refundedAt: true,
          deposit: { select: { quote: { select: { number: true } } } },
        },
      }),
    ]);
  const ref = (reference: string | null) => (reference ? `, ref. ${reference}` : '');

  const entries: StatementEntry[] = [];
  for (const balance of initialBalances)
    entries.push({
      at: balance.createdAt,
      key: `0:${balance.id}`,
      kind: 'INITIAL_BALANCE',
      description: balance.details ? `Initial balance · ${balance.details}` : 'Initial balance',
      chargeCents: balance.amountCents,
      creditCents: 0,
    });
  for (const invoice of invoices) {
    entries.push({
      at: invoice.issuedAt ?? invoice.createdAt,
      key: `a:${invoice.id}`,
      kind: 'INVOICE',
      description: `Invoice #${invoice.number} · ${invoice.title}`,
      chargeCents: invoice.totalCents,
      creditCents: 0,
    });
    if (invoice.status === 'BAD_DEBT' && invoice.badDebtCents)
      entries.push({
        at: invoice.badDebtAt ?? invoice.createdAt,
        key: `z:${invoice.id}`,
        kind: 'BAD_DEBT',
        description: `Invoice #${invoice.number} written off as bad debt`,
        chargeCents: 0,
        creditCents: invoice.badDebtCents,
      });
  }
  for (const payment of payments)
    entries.push({
      at: payment.createdAt,
      key: `p:${payment.id}`,
      kind: 'PAYMENT',
      description: `Payment for invoice #${payment.invoice.number} (${methodLabel[payment.method] ?? 'payment'}${ref(payment.reference)})`,
      chargeCents: 0,
      creditCents: payment.amountCents,
    });
  for (const payment of clientPayments)
    entries.push({
      at: payment.createdAt,
      key: `c:${payment.id}`,
      kind: 'CLIENT_PAYMENT',
      description: `Payment applied to account balance: ${payment.payments
        .map((row) => `#${row.invoice.number}`)
        .sort()
        .join(', ')} (${methodLabel[payment.method] ?? 'payment'}${ref(payment.reference)})`,
      chargeCents: 0,
      creditCents: payment.amountCents,
    });
  for (const deposit of deposits) {
    const reserved = deposit.applications.reduce((sum, row) => sum + row.amountCents, 0);
    const credit = deposit.amountCents - reserved;
    const source = deposit.quote ? `Deposit for ${quoteWord} #${deposit.quote.number}` : 'Deposit on account';
    const note = reserved
      ? `; ${credit === 0 ? 'held' : 'partly held'} for draft invoice ${deposit.applications.map((row) => `#${row.invoice.number}`).join(', ')} until it is issued`
      : '';
    entries.push({
      at: deposit.receivedAt,
      key: `d:${deposit.id}`,
      kind: 'DEPOSIT',
      description: `${source} (${methodLabel[deposit.method] ?? 'deposit'}${ref(deposit.reference)}${note})`,
      chargeCents: 0,
      creditCents: credit,
    });
  }
  for (const refund of refunds)
    entries.push({
      at: refund.refundedAt,
      key: `r:${refund.id}`,
      kind: 'REFUND',
      description: `Refund of payment for invoice #${refund.invoice.number} (${methodLabel[refund.method] ?? 'refund'}${ref(refund.reference)})`,
      chargeCents: refund.amountCents,
      creditCents: 0,
    });
  for (const deposit of refundedDeposits) {
    const source = deposit.quote ? `Deposit for ${quoteWord} #${deposit.quote.number}` : 'Deposit on account';
    entries.push({
      at: deposit.receivedAt,
      key: `d:${deposit.id}`,
      kind: 'DEPOSIT',
      description: `${source} (${methodLabel[deposit.method] ?? 'deposit'}${ref(deposit.reference)})`,
      chargeCents: 0,
      creditCents: deposit.amountCents,
    });
    entries.push({
      at: deposit.voidedAt ?? deposit.receivedAt,
      key: `e:${deposit.id}`,
      kind: 'REFUND',
      description: `Deposit refunded to the client (${source.toLowerCase()})`,
      chargeCents: deposit.amountCents,
      creditCents: 0,
    });
  }
  for (const refund of depositRefunds) {
    const source = refund.deposit.quote
      ? `deposit for ${quoteWord} #${refund.deposit.quote.number}`
      : 'deposit on account';
    entries.push({
      at: refund.refundedAt,
      key: `f:${refund.id}`,
      kind: 'REFUND',
      description: `Deposit credit refunded to the client (${source}; ${methodLabel[refund.method] ?? 'refund'}${ref(refund.reference)})`,
      chargeCents: refund.amountCents,
      creditCents: 0,
    });
  }
  const lines = runningLines(entries);
  let fromInstant: Date | null = null;
  if (input.range === 'FROM') {
    try {
      fromInstant = localMidnight(input.from!, company.timeZone);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }
  const period = selectPeriod(lines, input.range, fromInstant);
  // The company's line order and disclaimer.
  const settings = await statementSettings(tx, companyId);
  return {
    company,
    client,
    range: input.range,
    from: input.from ?? null,
    generatedAt: new Date(),
    openingCents: period.openingCents,
    closingCents: period.closingCents,
    closingLabel: balanceWording(period.closingCents),
    totals: period.totals,
    periodStart: period.periodStart,
    order: settings.order,
    disclaimer: settings.disclaimer,
    lines: orderedLines(period.lines, settings.order).map((line) => ({
      date: line.at,
      kind: line.kind,
      description: line.description,
      chargeCents: line.chargeCents,
      creditCents: line.creditCents,
      balanceCents: line.balanceCents,
    })),
  };
}
export type ClientStatement = Awaited<ReturnType<typeof clientStatement>>;

/** A readable download name, e.g. statement-larch-office-2026-10-16.pdf. */
export function statementFilename(statement: Pick<ClientStatement, 'client' | 'generatedAt'>) {
  const slug =
    statement.client.name
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, '-')
      .slice(0, 40) || 'client';
  return `statement-${slug}-${statement.generatedAt.toISOString().slice(0, 10)}.pdf`;
}
