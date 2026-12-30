/**
 * Online invoice payments on screens. The API decides; this words its answers. A payment
 * is "received" only when the provider confirmed it; returning from the provider is never taken as payment.
 */
export type OnlineStatus = 'PENDING' | 'SUCCEEDED' | 'REVIEW' | 'FAILED' | 'CANCELED' | 'EXPIRED';
export type PaymentOptions = { onlinePayments: boolean; test: boolean; methods: { card: boolean; bank: boolean } };
/** An online payment is for an invoice's balance or (kind DEPOSIT) a quote's deposit. */
export type ClientOnlinePayment = {
  id: string;
  kind?: 'INVOICE' | 'DEPOSIT';
  invoiceId: string | null;
  invoiceNumber: number | null;
  quoteNumber?: number | null;
  status: OnlineStatus;
  amountCents: number;
  currency: string;
  test: boolean;
  paymentId: string | null;
};
export type StaffOnlinePayment = {
  id: string;
  status: OnlineStatus;
  amountCents: number;
  currency: string;
  provider: string;
  method: string | null;
  providerPaymentId: string | null;
  failureCode: string | null;
  reviewReason: string | null;
  paymentId?: string | null;
  /** On a quote, the deposit it recorded. */ depositId?: string | null;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string;
};

/** Whether an invoice can be paid online now: online payments on, issued and not fully paid. */
export function payable(
  invoice: { status: string; totalCents?: number; paidCents?: number },
  options: PaymentOptions | null,
) {
  return (
    !!options?.onlinePayments &&
    ['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) &&
    (invoice.totalCents ?? 0) - (invoice.paidCents ?? 0) > 0
  );
}

/**
 * What the client may pay online on an invoice: the whole balance, or (when the business allows partial
 * payments on it, never on progress invoices) any amount from 1.00 (or the balance, if smaller) to the balance.
 */
export function partialRange(invoice: {
  totalCents?: number;
  paidCents?: number;
  allowPartialOnline?: boolean;
  pricingMode?: string;
}) {
  const balance = Math.max(0, (invoice.totalCents ?? 0) - (invoice.paidCents ?? 0));
  const allowed = !!invoice.allowPartialOnline && invoice.pricingMode !== 'PROGRESS' && balance > 0;
  return { allowed, min: allowed ? Math.min(100, balance) : balance, max: balance };
}
/** The request body for an online invoice payment of `amount` (currency units): nothing for the whole balance. */
export function invoicePayBody(amount: string, range: { allowed: boolean; min: number; max: number }) {
  if (!range.allowed || amount.trim() === '') return {};
  const cents = Math.round(Number(amount) * 100);
  if (!Number.isFinite(cents) || cents < range.min || cents > range.max)
    throw new Error(`Enter an amount from ${(range.min / 100).toFixed(2)} to ${(range.max / 100).toFixed(2)}.`);
  return cents === range.max ? {} : { amountCents: cents };
}

/** The deposit still to pay on a quote the client approved, when they can pay it online now (0 otherwise). */
export function depositDue(quote: { status: string; depositCents?: number; depositPaidCents?: number }) {
  return ['APPROVED', 'CONVERTED'].includes(quote.status)
    ? Math.max(0, (quote.depositCents ?? 0) - (quote.depositPaidCents ?? 0))
    : 0;
}
export const depositPayable = (
  quote: { status: string; depositCents?: number; depositPaidCents?: number },
  options: PaymentOptions | null,
) => !!options?.onlinePayments && depositDue(quote) > 0;

/** What the client sees after coming back from the payment page. `done` is false while the provider has not answered. */
export function returnMessage(
  payment: Pick<ClientOnlinePayment, 'status' | 'invoiceNumber' | 'test' | 'kind' | 'quoteNumber'>,
  company: string,
  quoteWord = 'quote',
) {
  const test = payment.test ? ' This was a test payment; no money moved.' : '';
  // A deposit is for the quote; anything else is for an invoice.
  const what =
    payment.kind === 'DEPOSIT'
      ? `the deposit for ${quoteWord} #${payment.quoteNumber}`
      : `invoice #${payment.invoiceNumber}`;
  switch (payment.status) {
    case 'SUCCEEDED':
      return { tone: 'success', done: true, text: `Payment received for ${what}. Thank you.${test}` } as const;
    case 'REVIEW':
      return {
        tone: 'info',
        done: true,
        text: `Your payment for ${what} was received and ${company} is checking it before it is applied.${test}`,
      } as const;
    case 'FAILED':
      return {
        tone: 'error',
        done: true,
        text: `The payment for ${what} did not go through. Nothing was charged. You can try again.`,
      } as const;
    case 'CANCELED':
      return { tone: 'info', done: true, text: `The payment for ${what} was cancelled. Nothing was charged.` } as const;
    case 'EXPIRED':
      return {
        tone: 'info',
        done: true,
        text: `The payment page for ${what} expired. Nothing was charged. You can try again.`,
      } as const;
    default:
      return { tone: 'info', done: false, text: `Confirming your payment for ${what}…` } as const;
  }
}

/** Staff words for an online payment's state. */
export const staffStatus: Record<OnlineStatus, string> = {
  PENDING: 'Waiting for the payment provider',
  SUCCEEDED: 'Paid online',
  REVIEW: 'Taken, not applied: needs review',
  FAILED: 'Failed',
  CANCELED: 'Cancelled by the client',
  EXPIRED: 'Expired',
};
export const reviewText: Record<string, string> = {
  BALANCE_CHANGED:
    'The invoice balance changed before the provider confirmed this payment (for example a payment recorded meanwhile), so it was not applied. Refund it with the provider or record it as client credit.',
  AMOUNT_MISMATCH:
    'The provider confirmed a different amount than was asked for, so it was not applied. Check the payment with the provider.',
  // A quote's deposit paid online.
  DEPOSIT_CHANGED:
    'Another deposit was recorded for this quote, or it is no longer approved, before the provider confirmed this payment, so it was not recorded. Refund it with the provider, or record it as a deposit.',
};
