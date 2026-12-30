import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, record } from '../common/prisma';
import { recordInvoicePayment } from '../finance/invoice-payment';
import { recordDeposit } from '../finance/deposits';
import {
  paymentsConfig,
  PaymentProviderError,
  type PaymentProvider,
  type PaymentsConfig,
  type ProviderEvent,
  type ProviderOutcome,
} from './payment-provider';
import { sha256, SimulatedGateway } from './simulated-gateway';

const RECONCILE_INTERVAL_MS = 5 * 60_000;
const RECONCILE_AFTER_MS = 10 * 60_000;
export type ApplyResult = 'APPLIED' | 'REVIEW' | 'FAILED' | 'CANCELED' | 'EXPIRED' | 'IGNORED' | 'UNKNOWN_SESSION';
const terminal: Record<Exclude<ProviderOutcome, 'SUCCEEDED' | 'PENDING'>, 'FAILED' | 'CANCELED' | 'EXPIRED'> = {
  FAILED: 'FAILED',
  CANCELED: 'CANCELED',
  EXPIRED: 'EXPIRED',
};

/** What is left to collect of a quote's required deposit (deposits recorded, not voided, count as collected). */
export const depositDue = (quote: { depositCents: number; deposits: { amountCents: number }[] }) =>
  Math.max(0, quote.depositCents - quote.deposits.reduce((sum, row) => sum + row.amountCents, 0));

/** The smallest part of an invoice a client may pay online, in minor units (1.00). */
export const MIN_PARTIAL_CENTS = 100;
/**
 * The amount of an invoice checkout: the whole balance, or a part the client chose when the invoice allows it, from
 * 1.00 (or the balance, if smaller) to the balance.
 */
export function partialAmount(owedCents: number, requestedCents: number | undefined, allowed: boolean) {
  if (requestedCents === undefined || requestedCents === owedCents) return owedCents;
  if (!allowed)
    throw new ConflictException({ code: 'PARTIAL_NOT_ALLOWED', message: 'This invoice is paid in full online.' });
  if (requestedCents > owedCents)
    throw new BadRequestException({ code: 'AMOUNT_TOO_HIGH', message: "That is more than this invoice's balance." });
  if (requestedCents < Math.min(MIN_PARTIAL_CENTS, owedCents))
    throw new BadRequestException({ code: 'AMOUNT_TOO_LOW', message: 'Pay at least 1.00 online.' });
  return requestedCents;
}

/** The first of the deployment's web origins (WEB_ORIGIN may list several, separated by commas). */
export const webOrigin = () =>
  (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0].trim().replace(/\/+$/, '');

/**
 * Online invoice payments (docs/features/payments.md), provider-neutral.
 * - Checkout: a client asks to pay an invoice's balance; a PENDING online payment and a provider checkout are created.
 * - Outcome: only the provider's confirmation (a verified webhook, or reconciliation asking the provider) records the
 *   invoice payment, through the same rule as staff payments. The client's return to the client hub records nothing.
 * - Review: money confirmed for more than the balance left (an offline payment or another checkout came first), or for a
 *   different amount, is never applied automatically; it waits for staff as REVIEW.
 * - Reconciliation: every five minutes, pending payments older than ten minutes are checked with the provider.
 */
@Injectable()
export class OnlinePaymentsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OnlinePaymentsService.name);
  readonly config: PaymentsConfig;
  readonly provider: PaymentProvider | null;
  private timer?: NodeJS.Timeout;
  private active?: Promise<unknown>;

  constructor(private readonly db: PrismaService) {
    this.config = paymentsConfig();
    this.provider =
      this.config.mode === 'simulated'
        ? new SimulatedGateway(
            webOrigin(),
            `http://127.0.0.1:${process.env.PORT ?? 4100}/api/v1/webhooks/payments/simulated`,
            (process.env.PAYMENTS_SIMULATED_WEBHOOKS ?? 'on').toLowerCase() !== 'off',
          )
        : null;
  }

  onModuleInit() {
    if (!this.provider || (process.env.PAYMENTS_RECONCILE ?? 'on').toLowerCase() === 'off') return;
    this.timer = setInterval(() => {
      if (this.active) return;
      this.active = this.reconcile()
        .catch(() => this.logger.warn('Online payment reconciliation failed; it runs again shortly'))
        .finally(() => {
          this.active = undefined;
        });
    }, RECONCILE_INTERVAL_MS);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }

  /** Whether this company's clients can pay online now. */
  async enabled(companyId: string) {
    if (!this.provider) return false;
    const company = await this.db.company.findUnique({
      where: { id: companyId },
      select: { acceptOnlinePayments: true },
    });
    return !!company?.acceptOnlinePayments;
  }

  status() {
    const provider = this.provider;
    return {
      mode: provider ? this.config.mode : 'off',
      configured: !!provider,
      provider: provider?.name ?? null,
      test: provider?.capabilities.test ?? false,
      methods: provider
        ? { card: provider.capabilities.card, bank: provider.capabilities.bank }
        : { card: false, bank: false },
    };
  }

  /**
   * A client's checkout for an invoice's whole balance, or part of it when the business allows partial
   * payments on that invoice: at least 1.00 (or the balance, if smaller), at most the balance.
   */
  async checkout(access: { companyId: string; clientId: string }, invoiceId: string, requestedCents?: number) {
    const provider = this.provider;
    if (!provider || !(await this.enabled(access.companyId)))
      throw new ConflictException({
        code: 'ONLINE_PAYMENTS_OFF',
        message: 'Online payment is not available. Please pay the business another way.',
      });
    const invoice = await this.db.invoice.findFirst({
      where: { id: invoiceId, companyId: access.companyId, clientId: access.clientId },
      select: {
        id: true,
        number: true,
        status: true,
        totalCents: true,
        paidCents: true,
        allowPartialOnline: true,
        pricingMode: true,
        client: { select: { name: true, email: true } },
        company: { select: { name: true, currency: true } },
      },
    });
    if (!invoice || ['DRAFT', 'VOID'].includes(invoice.status)) throw new NotFoundException('Invoice not found');
    const owed = invoice.totalCents - invoice.paidCents;
    if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || owed <= 0)
      throw new ConflictException({ code: 'NOTHING_TO_PAY', message: 'This invoice has nothing left to pay.' });
    const balance = partialAmount(
      owed,
      requestedCents,
      invoice.allowPartialOnline && invoice.pricingMode !== 'PROGRESS',
    );
    const reference = `op_${randomBytes(12).toString('hex')}`;
    let session;
    try {
      session = await provider.createCheckout({
        reference,
        amountCents: balance,
        currency: invoice.company.currency,
        description: `${invoice.company.name} · Invoice #${invoice.number}`,
        returnUrl: `${webOrigin()}/portal?payment=${encodeURIComponent(reference)}`,
        customer: { name: invoice.client.name, email: invoice.client.email },
      });
    } catch (error) {
      if (error instanceof PaymentProviderError)
        throw new ServiceUnavailableException({
          code: 'PAYMENT_PROVIDER_UNAVAILABLE',
          message: 'Online payment could not be started. Please try again later.',
        });
      throw error;
    }
    const payment = await this.db.serial(async (tx) => {
      const created = await tx.onlinePayment.create({
        data: {
          id: reference,
          companyId: access.companyId,
          invoiceId: invoice.id,
          clientId: access.clientId,
          provider: provider.name,
          sessionId: session.sessionId,
          amountCents: balance,
          currency: invoice.company.currency,
          expiresAt: session.expiresAt,
        },
      });
      await record(tx, { id: null, companyId: access.companyId }, 'payment.online_started', 'invoice', invoice.id, {
        onlinePaymentId: created.id,
        provider: provider.name,
        amountCents: balance,
      });
      return created;
    });
    return {
      onlinePaymentId: payment.id,
      redirectUrl: session.redirectUrl,
      amountCents: balance,
      currency: payment.currency,
      test: provider.capabilities.test,
    };
  }

  /**
   * A client's checkout for the deposit still to collect on an approved quote. The
   * whole amount, never part of it. Paid, it is recorded as a card deposit.
   */
  async checkoutDeposit(access: { companyId: string; clientId: string }, quoteId: string) {
    const provider = this.provider;
    if (!provider || !(await this.enabled(access.companyId)))
      throw new ConflictException({
        code: 'ONLINE_PAYMENTS_OFF',
        message: 'Online payment is not available. Please pay the business another way.',
      });
    const quote = await this.db.quote.findFirst({
      where: { id: quoteId, companyId: access.companyId, clientId: access.clientId },
      select: {
        id: true,
        number: true,
        status: true,
        depositCents: true,
        deposits: { where: { voidedAt: null }, select: { amountCents: true } },
        client: { select: { name: true, email: true } },
        company: { select: { name: true, currency: true, quoteAsEstimate: true } },
      },
    });
    if (!quote) throw new NotFoundException('Quote not found');
    const due = depositDue(quote);
    if (!['APPROVED', 'CONVERTED'].includes(quote.status) || due <= 0)
      throw new ConflictException({ code: 'NOTHING_TO_PAY', message: 'This quote has no deposit to pay.' });
    const reference = `op_${randomBytes(12).toString('hex')}`;
    let session;
    try {
      session = await provider.createCheckout({
        reference,
        amountCents: due,
        currency: quote.company.currency,
        description: `${quote.company.name} · Deposit for ${quote.company.quoteAsEstimate ? 'estimate' : 'quote'} #${quote.number}`,
        returnUrl: `${webOrigin()}/portal?payment=${encodeURIComponent(reference)}`,
        customer: { name: quote.client.name, email: quote.client.email },
      });
    } catch (error) {
      if (error instanceof PaymentProviderError)
        throw new ServiceUnavailableException({
          code: 'PAYMENT_PROVIDER_UNAVAILABLE',
          message: 'Online payment could not be started. Please try again later.',
        });
      throw error;
    }
    const payment = await this.db.serial(async (tx) => {
      const created = await tx.onlinePayment.create({
        data: {
          id: reference,
          companyId: access.companyId,
          quoteId: quote.id,
          clientId: access.clientId,
          provider: provider.name,
          sessionId: session.sessionId,
          amountCents: due,
          currency: quote.company.currency,
          expiresAt: session.expiresAt,
        },
      });
      await record(tx, { id: null, companyId: access.companyId }, 'payment.online_started', 'quote', quote.id, {
        onlinePaymentId: created.id,
        provider: provider.name,
        amountCents: due,
        deposit: true,
      });
      return created;
    });
    return {
      onlinePaymentId: payment.id,
      redirectUrl: session.redirectUrl,
      amountCents: due,
      currency: payment.currency,
      test: provider.capabilities.test,
    };
  }

  /** A provider webhook: verified, recorded once by its id, then applied. */
  async webhook(providerName: string, rawBody: Buffer, headers: Record<string, string | string[] | undefined>) {
    const provider = this.provider;
    if (!provider || provider.name !== providerName) throw new NotFoundException('Unknown payment provider');
    const event = provider.verifyWebhook(rawBody, headers);
    const digest = sha256(rawBody);
    return this.db.serial(async (tx) => {
      if (
        await tx.paymentProviderEvent.findUnique({
          where: { provider_eventId: { provider: provider.name, eventId: event.eventId } },
        })
      )
        return { received: true, duplicate: true };
      const outcome = await this.applyIn(tx, provider.name, event.sessionId, event.outcome, event);
      const online = await tx.onlinePayment.findUnique({
        where: { provider_sessionId: { provider: provider.name, sessionId: event.sessionId } },
        select: { id: true },
      });
      await tx.paymentProviderEvent.create({
        data: {
          provider: provider.name,
          eventId: event.eventId,
          type: event.type.slice(0, 60),
          onlinePaymentId: online?.id ?? null,
          outcome,
          payloadSha256: digest,
        },
      });
      return { received: true, outcome };
    });
  }

  /** Pending payments older than ten minutes (or all of one company's, for tests and operators), checked with the provider. */
  async reconcile(now = new Date(), companyId?: string) {
    const provider = this.provider;
    if (!provider) return { checked: 0 };
    const pending = await this.db.onlinePayment.findMany({
      where: {
        status: 'PENDING',
        provider: provider.name,
        ...(companyId ? { companyId } : { createdAt: { lt: new Date(now.getTime() - RECONCILE_AFTER_MS) } }),
      },
      select: { sessionId: true, expiresAt: true },
      take: 200,
    });
    let checked = 0;
    for (const row of pending) {
      const found = await provider.fetchCheckout(row.sessionId).catch(() => undefined);
      if (found === undefined) continue;
      // A session the provider no longer knows took no money once it has expired.
      const outcome: ProviderOutcome = found ? found.outcome : row.expiresAt <= now ? 'EXPIRED' : 'PENDING';
      if (outcome === 'PENDING') continue;
      await this.db.serial((tx) =>
        this.applyIn(
          tx,
          provider.name,
          row.sessionId,
          outcome,
          found ?? { amountCents: 0, currency: '', method: null, providerPaymentId: null, failureCode: null },
        ),
      );
      checked++;
    }
    return { checked };
  }

  /** What a provider says happened, applied once: the PENDING row moves to its final state. */
  private async applyIn(
    tx: Prisma.TransactionClient,
    provider: string,
    sessionId: string,
    outcome: ProviderOutcome,
    details: Pick<ProviderEvent, 'amountCents' | 'currency' | 'method' | 'providerPaymentId' | 'failureCode'>,
  ): Promise<ApplyResult> {
    const online = await tx.onlinePayment.findUnique({ where: { provider_sessionId: { provider, sessionId } } });
    if (!online) return 'UNKNOWN_SESSION';
    if (online.status !== 'PENDING' || outcome === 'PENDING') return 'IGNORED';
    const system = { id: null, companyId: online.companyId };
    const now = new Date();
    // A quote's deposit, or an invoice's balance (the audit entries sit on that record).
    const [entity, entityId] = online.quoteId
      ? (['quote', online.quoteId] as const)
      : (['invoice', online.invoiceId as string] as const);
    if (outcome !== 'SUCCEEDED') {
      const status = terminal[outcome];
      await tx.onlinePayment.update({
        where: { id: online.id },
        data: {
          status,
          completedAt: now,
          ...(status === 'FAILED' ? { failureCode: (details.failureCode ?? 'FAILED').slice(0, 60) } : {}),
        },
      });
      await record(tx, system, `payment.online_${status.toLowerCase()}`, entity, entityId, {
        onlinePaymentId: online.id,
        provider,
      });
      return status;
    }
    const method =
      (details.method ?? 'CARD')
        .toUpperCase()
        .replace(/[^A-Z_]/g, '')
        .slice(0, 20) || 'CARD';
    const providerPaymentId = details.providerPaymentId?.slice(0, 200) ?? null;
    const reference =
      `Paid online${provider === 'simulated' ? ' (test gateway, no money moved)' : ''}${providerPaymentId ? ` · ${providerPaymentId}` : ''}`.slice(
        0,
        300,
      );
    if (online.quoteId) {
      const quote = await tx.quote.findUniqueOrThrow({
        where: { id: online.quoteId },
        select: {
          id: true,
          status: true,
          depositCents: true,
          deposits: { where: { voidedAt: null }, select: { amountCents: true } },
        },
      });
      // Another deposit recorded meanwhile (offline, or another checkout), or a quote no longer approved: staff decide.
      const reason =
        details.amountCents !== online.amountCents || details.currency !== online.currency
          ? 'AMOUNT_MISMATCH'
          : !['APPROVED', 'CONVERTED'].includes(quote.status) || online.amountCents > depositDue(quote)
            ? 'DEPOSIT_CHANGED'
            : null;
      if (reason) {
        await tx.onlinePayment.update({
          where: { id: online.id },
          data: { status: 'REVIEW', reviewReason: reason, method, providerPaymentId, completedAt: now },
        });
        await record(tx, system, 'payment.online_review', 'quote', quote.id, {
          onlinePaymentId: online.id,
          provider,
          reason,
          amountCents: online.amountCents,
          deposit: true,
        });
        return 'REVIEW';
      }
      const deposit = await recordDeposit(
        tx,
        system,
        { clientId: online.clientId, quoteId: quote.id },
        {
          amountCents: online.amountCents,
          method: 'CARD',
          reference,
          receivedAt: now.toISOString(),
          idempotencyKey: `online:${online.id}`,
        },
      );
      await tx.onlinePayment.update({
        where: { id: online.id },
        data: { status: 'SUCCEEDED', depositId: deposit.id, method, providerPaymentId, completedAt: now },
      });
      await record(tx, system, 'payment.online_received', 'quote', quote.id, {
        onlinePaymentId: online.id,
        depositId: deposit.id,
        provider,
        amountCents: online.amountCents,
        deposit: true,
      });
      return 'APPLIED';
    }
    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: online.invoiceId as string },
      select: { id: true, status: true, totalCents: true, paidCents: true },
    });
    const reason =
      details.amountCents !== online.amountCents || details.currency !== online.currency
        ? 'AMOUNT_MISMATCH'
        : !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) ||
            online.amountCents > invoice.totalCents - invoice.paidCents
          ? 'BALANCE_CHANGED'
          : null;
    if (reason) {
      await tx.onlinePayment.update({
        where: { id: online.id },
        data: { status: 'REVIEW', reviewReason: reason, method, providerPaymentId, completedAt: now },
      });
      await record(tx, system, 'payment.online_review', 'invoice', invoice.id, {
        onlinePaymentId: online.id,
        provider,
        reason,
        amountCents: online.amountCents,
      });
      return 'REVIEW';
    }
    const { payment } = await recordInvoicePayment(tx, system, invoice, {
      amountCents: online.amountCents,
      method: 'CARD',
      reference,
      idempotencyKey: `online:${online.id}`,
    });
    await tx.onlinePayment.update({
      where: { id: online.id },
      data: { status: 'SUCCEEDED', paymentId: payment.id, method, providerPaymentId, completedAt: now },
    });
    await record(tx, system, 'payment.online_received', 'invoice', invoice.id, {
      onlinePaymentId: online.id,
      paymentId: payment.id,
      provider,
      amountCents: online.amountCents,
    });
    return 'APPLIED';
  }

  /** The client's view of one of their online payments (the client hub after returning). */
  async clientView(access: { companyId: string; clientId: string }, id: string) {
    const online = await this.db.onlinePayment.findFirst({
      where: { id, companyId: access.companyId, clientId: access.clientId },
      select: {
        id: true,
        invoiceId: true,
        quoteId: true,
        status: true,
        amountCents: true,
        currency: true,
        provider: true,
        createdAt: true,
        completedAt: true,
        paymentId: true,
        depositId: true,
        invoice: { select: { number: true } },
        quote: { select: { number: true } },
      },
    });
    if (!online) throw new NotFoundException('Payment not found');
    // Staff review is the business's concern; the client sees that the payment was received and is being checked.
    // A deposit for a quote carries the quote instead of an invoice.
    return {
      id: online.id,
      kind: online.quoteId ? ('DEPOSIT' as const) : ('INVOICE' as const),
      invoiceId: online.invoiceId,
      invoiceNumber: online.invoice?.number ?? null,
      quoteId: online.quoteId,
      quoteNumber: online.quote?.number ?? null,
      status: online.status,
      amountCents: online.amountCents,
      currency: online.currency,
      test: online.provider === 'simulated',
      paymentId: online.paymentId,
      depositId: online.depositId,
      createdAt: online.createdAt,
      completedAt: online.completedAt,
    };
  }
}
