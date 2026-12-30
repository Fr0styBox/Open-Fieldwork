import { createHash, randomBytes } from 'node:crypto';
import {
  checkWebhookSignature,
  newSecret,
  PaymentProviderError,
  signWebhook,
  type CheckoutRequest,
  type CheckoutSession,
  type PaymentProvider,
  type ProviderEvent,
  type ProviderOutcome,
} from './payment-provider';

type Session = CheckoutRequest & {
  sessionId: string;
  expiresAt: Date;
  status: 'OPEN' | 'PAID' | 'DECLINED' | 'CANCELED';
  providerPaymentId: string | null;
};
export type SimulatedChoice = 'PAY' | 'DECLINE' | 'CANCEL';
const SESSION_MINUTES = 30;

/**
 * PAYMENTS_MODE=simulated (development and tests; refused in production): a stand-in payment provider inside the API.
 * It never moves money. A checkout opens Open Fieldwork's own test checkout page, where the tester pays, declines or
 * cancels; the gateway then sends a signed webhook to Open Fieldwork's webhook route over HTTP, as a real provider
 * would, so the signature, replay and duplicate checks are exercised. Sessions live in this process's memory; a lost
 * one reconciles as expired. PAYMENTS_SIMULATED_WEBHOOKS=off keeps the webhooks back, to exercise reconciliation.
 */
export class SimulatedGateway implements PaymentProvider {
  readonly name = 'simulated';
  readonly capabilities = { card: true, bank: false, refunds: false, savedMethods: false, payouts: false, test: true };
  readonly secret = newSecret();
  private readonly sessions = new Map<string, Session>();
  readonly delivered: { eventId: string; status: number | null }[] = [];

  constructor(
    private readonly webOrigin: string,
    private readonly webhookUrl: string,
    private readonly sendWebhooks = true,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async createCheckout(request: CheckoutRequest): Promise<CheckoutSession> {
    const sessionId = `sim_${randomBytes(16).toString('hex')}`;
    const expiresAt = new Date(Date.now() + SESSION_MINUTES * 60_000);
    this.sessions.set(sessionId, { ...request, sessionId, expiresAt, status: 'OPEN', providerPaymentId: null });
    return { sessionId, redirectUrl: `${this.webOrigin}/test-checkout/${sessionId}`, expiresAt };
  }

  /** What the test checkout page shows; null for an unknown session. */
  session(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      amountCents: session.amountCents,
      currency: session.currency,
      description: session.description,
      status: this.outcomeOf(session),
      expiresAt: session.expiresAt,
      returnUrl: session.returnUrl,
    };
  }

  /** The tester's choice on the test checkout page; sends the webhook. */
  async complete(sessionId: string, choice: SimulatedChoice) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new PaymentProviderError('INVALID');
    if (session.status !== 'OPEN' || session.expiresAt.getTime() <= Date.now())
      return { outcome: this.outcomeOf(session), returnUrl: session.returnUrl, sent: false };
    session.status = choice === 'PAY' ? 'PAID' : choice === 'DECLINE' ? 'DECLINED' : 'CANCELED';
    if (session.status === 'PAID') session.providerPaymentId = `simpay_${randomBytes(8).toString('hex')}`;
    const event: ProviderEvent = {
      eventId: `simevt_${randomBytes(12).toString('hex')}`,
      type:
        session.status === 'PAID'
          ? 'checkout.succeeded'
          : session.status === 'DECLINED'
            ? 'checkout.failed'
            : 'checkout.canceled',
      sessionId,
      outcome: this.outcomeOf(session),
      amountCents: session.amountCents,
      currency: session.currency,
      method: session.status === 'PAID' ? 'CARD' : null,
      providerPaymentId: session.providerPaymentId,
      failureCode: session.status === 'DECLINED' ? 'CARD_DECLINED' : null,
    };
    let sent = false;
    if (this.sendWebhooks) {
      const body = Buffer.from(JSON.stringify(event));
      try {
        const response = await this.fetcher(this.webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-simulated-signature': signWebhook(this.secret, body, new Date()),
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        this.delivered.push({ eventId: event.eventId, status: response.status });
        sent = response.ok;
      } catch {
        this.delivered.push({ eventId: event.eventId, status: null });
      }
    }
    return { outcome: event.outcome, returnUrl: session.returnUrl, sent };
  }

  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    now = new Date(),
  ): ProviderEvent {
    const header = headers['x-simulated-signature'];
    if (!checkWebhookSignature(this.secret, rawBody, Array.isArray(header) ? header[0] : header, now))
      throw new PaymentProviderError('SIGNATURE');
    let event: ProviderEvent;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new PaymentProviderError('INVALID');
    }
    const outcomes: ProviderOutcome[] = ['SUCCEEDED', 'FAILED', 'CANCELED', 'EXPIRED', 'PENDING'];
    if (
      typeof event?.eventId !== 'string' ||
      typeof event.sessionId !== 'string' ||
      !outcomes.includes(event.outcome) ||
      !Number.isInteger(event.amountCents) ||
      typeof event.currency !== 'string'
    )
      throw new PaymentProviderError('INVALID');
    return event;
  }

  async fetchCheckout(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      outcome: this.outcomeOf(session),
      amountCents: session.amountCents,
      currency: session.currency,
      method: session.status === 'PAID' ? 'CARD' : null,
      providerPaymentId: session.providerPaymentId,
      failureCode: session.status === 'DECLINED' ? 'CARD_DECLINED' : null,
    };
  }

  private outcomeOf(session: Session): ProviderOutcome {
    if (session.status === 'PAID') return 'SUCCEEDED';
    if (session.status === 'DECLINED') return 'FAILED';
    if (session.status === 'CANCELED') return 'CANCELED';
    return session.expiresAt.getTime() <= Date.now() ? 'EXPIRED' : 'PENDING';
  }
}

export const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
