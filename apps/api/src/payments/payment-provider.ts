import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The payment boundary (docs/features/payments.md). Business code works with these types and
 * never with a provider's SDK, keys or response shapes. The only adapter so far is a
 * simulated gateway for development and tests; docs/architecture/integrations.md describes how to add a real one.
 */
export type PaymentsMode = 'off' | 'simulated';
export const paymentsModes = ['off', 'simulated'] as const;

export type CheckoutRequest = {
  /** Open Fieldwork's own id for this online payment, sent as the provider's reference. */
  reference: string;
  amountCents: number;
  currency: string;
  description: string;
  /** Where the provider sends the client back afterwards (the client hub). */
  returnUrl: string;
  customer: { name: string; email: string | null };
};
export type CheckoutSession = { sessionId: string; redirectUrl: string; expiresAt: Date };
/** What a provider event says happened to a checkout. */
export type ProviderOutcome = 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'EXPIRED' | 'PENDING';
export type ProviderEvent = {
  eventId: string;
  type: string;
  sessionId: string;
  outcome: ProviderOutcome;
  amountCents: number;
  currency: string;
  method: string | null;
  providerPaymentId: string | null;
  failureCode: string | null;
};

/** Safe failure codes; provider messages, URLs and keys never leave the adapter. */
export type PaymentFailure = 'UNAVAILABLE' | 'DENIED' | 'INVALID' | 'SIGNATURE';
export class PaymentProviderError extends Error {
  constructor(readonly code: PaymentFailure) {
    super(`Payment provider: ${code}`);
  }
}

/**
 * The capabilities an adapter declares (docs/architecture/integrations.md): which methods it takes, whether it
 * refunds, saves methods or pays out, and whether its results are tests that never move money.
 */
export interface PaymentProvider {
  readonly name: string;
  readonly capabilities: {
    card: boolean;
    bank: boolean;
    refunds: boolean;
    savedMethods: boolean;
    payouts: boolean;
    test: boolean;
  };
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /** Checks the signature and freshness of a webhook and reads it; throws PaymentProviderError("SIGNATURE") otherwise. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, now?: Date): ProviderEvent;
  /** The provider's own view of a checkout, for reconciliation. */
  fetchCheckout(sessionId: string): Promise<{
    outcome: ProviderOutcome;
    amountCents: number;
    currency: string;
    method: string | null;
    providerPaymentId: string | null;
    failureCode: string | null;
  } | null>;
}

export type PaymentsConfig = { mode: PaymentsMode };

/**
 * Deployment configuration (never a company setting): PAYMENTS_MODE off (default) or simulated (development and
 * tests; refused in production). A wrong setting stops the API at start.
 */
export function paymentsConfig(env: NodeJS.ProcessEnv = process.env): PaymentsConfig {
  const mode = (env.PAYMENTS_MODE ?? '').trim().toLowerCase() || 'off';
  if (!(paymentsModes as readonly string[]).includes(mode))
    throw new Error('PAYMENTS_MODE must be off or simulated (no real payment provider is included yet)');
  if (mode === 'simulated' && env.NODE_ENV === 'production')
    throw new Error(
      'PAYMENTS_MODE=simulated is for tests and local development; it never moves money and is refused in production',
    );
  return { mode: mode as PaymentsMode };
}

/** Webhook signature `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, accepted for five minutes. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export function signWebhook(secret: Buffer, rawBody: Buffer | string, at: Date) {
  const t = Math.floor(at.getTime() / 1000);
  const mac = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
  return `t=${t},v1=${mac}`;
}
export function checkWebhookSignature(secret: Buffer, rawBody: Buffer, header: string | undefined, now: Date) {
  const parts = Object.fromEntries(
    (header ?? '')
      .split(',')
      .map((part) => part.trim().split('=', 2))
      .filter((pair) => pair.length === 2),
  );
  const t = Number(parts.t),
    given = parts.v1 ?? '';
  if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(given)) return false;
  if (Math.abs(now.getTime() / 1000 - t) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(given, 'hex'));
}
export const newSecret = () => randomBytes(32);
