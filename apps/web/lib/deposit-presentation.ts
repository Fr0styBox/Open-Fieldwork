// Deposits and client credit. The API calculates every amount; these helpers convert form
// input and describe states. Deposits are offline bookkeeping: nothing here charges a card.
export type DepositKind = 'NONE' | 'FIXED' | 'PERCENT';
export type DepositApplication = {
  id: string;
  invoiceId: string;
  amountCents: number;
  appliedAt: string;
  releasedAt: string | null;
  releaseReason: 'INVOICE_VOIDED' | 'REMOVED' | null;
  invoice?: { id: string; number: number; status: string };
};
export type Deposit = {
  id: string;
  clientId: string;
  quoteId: string | null;
  quote?: { id: string; number: number } | null;
  amountCents: number;
  appliedCents: number;
  availableCents: number;
  method: string;
  reference: string | null;
  receivedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  /** Raised by each correction. */ version?: number;
  applications: DepositApplication[];
  /** Credit returned to the client. */ refundedCents?: number;
  refunds?: DepositRefund[];
  /** Paid online in the client hub (not edited or voided). */ paidOnline?: boolean;
  testPayment?: boolean;
};
export type DepositRefund = {
  id: string;
  amountCents: number;
  method: string;
  reference: string | null;
  note: string | null;
  refundedAt: string;
};
export type InvoiceDepositApplication = Omit<DepositApplication, 'invoiceId' | 'invoice'> & {
  depositId: string;
  deposit: {
    id: string;
    method: string;
    reference: string | null;
    receivedAt: string;
    quoteId: string | null;
    quote?: { number: number } | null;
  };
};
/** What the client owed before Open Fieldwork, outstanding until removed. */
export type InitialBalance = {
  id: string;
  amountCents: number;
  details: string | null;
  createdAt: string;
  createdBy: string | null;
};
export type ClientBilling = {
  outstandingCents: number;
  creditCents: number;
  balanceCents: number;
  /** Standing initial balances, included in outstandingCents. */ initialBalanceCents?: number;
  initialBalances?: InitialBalance[];
  openInvoices: {
    id: string;
    number: number;
    status: string;
    totalCents: number;
    paidCents: number;
    balanceCents: number;
    dueAt: string | null;
  }[];
  deposits: Deposit[];
  /** Payments received for several invoices. */ payments?: import('./client-payments').ClientPaymentView[];
};

export const depositMethods = [
  ['BANK_TRANSFER', 'Bank transfer'],
  ['CASH', 'Cash'],
  ['CHECK', 'Check'],
  ['CARD', 'Card (processed externally)'],
  ['OTHER', 'Other'],
] as const;
export const depositMethodLabel = (method: string) =>
  depositMethods.find(([value]) => value === method)?.[1] ?? 'Other';
/**
 * How a payment or deposit was paid. One the client paid online in the client hub reads "Card (online)" (through
 * the test gateway "Card (online, test gateway)": no money moved); one staff recorded keeps its label, such as "Card
 * (processed externally)".
 */
export const paidMethodLabel = (method: string, paid: { online?: boolean; test?: boolean } = {}) =>
  paid.online
    ? `${depositMethodLabel(method).split(' (')[0]} (online${paid.test ? ', test gateway' : ''})`
    : depositMethodLabel(method);

/** Form value to API requirement: a fixed amount in currency units becomes cents, a percentage becomes basis points. */
export function requirementFromForm(kind: DepositKind, raw: string) {
  if (kind === 'NONE') return { kind, value: 0 };
  const number = Number(raw);
  if (!Number.isFinite(number) || number <= 0) return null;
  return { kind, value: Math.round(number * 100) };
}
/** API requirement to the form's text value. */
export const requirementToForm = (kind: string | undefined, value: number | undefined) =>
  (kind === 'FIXED' || kind === 'PERCENT') && value ? String(value / 100) : '';

export function requirementSummary(kind: string | undefined, value: number | undefined) {
  if (kind === 'PERCENT' && value) return `${Number((value / 100).toFixed(2))}% of the quote total`;
  if (kind === 'FIXED') return 'Fixed amount';
  return 'No deposit required';
}

/** Required amount still to record for a quote: required minus non-voided deposits recorded for it. */
export function remainingRequired(
  requiredCents: number | undefined,
  deposits: Pick<Deposit, 'amountCents' | 'voidedAt'>[] | undefined,
) {
  const recorded = (deposits ?? []).filter((row) => !row.voidedAt).reduce((sum, row) => sum + row.amountCents, 0);
  return Math.max(0, (requiredCents ?? 0) - recorded);
}

export function applicationLabel(application: Pick<DepositApplication, 'releasedAt' | 'releaseReason'>) {
  if (!application.releasedAt) return 'Applied';
  return application.releaseReason === 'INVOICE_VOIDED'
    ? 'Returned to credit (invoice voided)'
    : 'Removed (returned to credit)';
}

/**
 * The correction to send for a deposit, only the fields that changed (null when nothing did). The date received
 * is a company-local day; an unchanged day keeps the stored time.
 */
export function depositEditBody(
  deposit: Pick<Deposit, 'method' | 'reference' | 'version'> & { receivedDay: string },
  form: { method: string; reference: string; receivedDay: string },
  dayToIso: (day: string) => string,
) {
  const reference = form.reference.trim() || null;
  const body: { version: number; method?: string; reference?: string | null; receivedAt?: string } = {
    version: deposit.version ?? 1,
  };
  if (form.method !== deposit.method) body.method = form.method;
  if (reference !== (deposit.reference ?? null)) body.reference = reference;
  if (form.receivedDay && form.receivedDay !== deposit.receivedDay) body.receivedAt = dayToIso(form.receivedDay);
  return Object.keys(body).length > 1 ? body : null;
}

/** A deposit's unapplied credit can be refunded while some is left and it is not voided (none once voided). */
export const canRefundDeposit = (deposit: Pick<Deposit, 'voidedAt' | 'availableCents'>) =>
  !deposit.voidedAt && deposit.availableCents > 0;
/** A deposit is voided only while none of it is applied or refunded (refund the rest instead). */
export const canVoidDeposit = (
  deposit: Pick<Deposit, 'voidedAt' | 'appliedCents'> & { refundedCents?: number; paidOnline?: boolean },
) => !deposit.voidedAt && !deposit.paidOnline && deposit.appliedCents === 0 && !(deposit.refundedCents ?? 0);
/** A payment taken through the provider is not edited. */
export const canEditDeposit = (deposit: Pick<Deposit, 'voidedAt'> & { paidOnline?: boolean }) =>
  !deposit.voidedAt && !deposit.paidOnline;

/** Why a deposit was voided, in words (REFUNDED is money returned to the client). */
export const voidReasonLabel = (reason: string | null) =>
  reason === 'DUPLICATE' ? 'Duplicate' : reason === 'REFUNDED' ? 'Refunded to the client' : 'Recorded in error';

export function depositState(
  deposit: Pick<Deposit, 'voidedAt' | 'availableCents' | 'appliedCents'> & {
    voidReason?: string | null;
    amountCents?: number;
    refundedCents?: number;
  },
) {
  // A deposit returned to the client.
  if (deposit.voidedAt && deposit.voidReason === 'REFUNDED') return 'Refunded';
  if (deposit.voidedAt) return 'Voided';
  // All or part of its credit returned.
  const refunded = deposit.refundedCents ?? 0;
  if (refunded > 0)
    return deposit.amountCents !== undefined && refunded >= deposit.amountCents ? 'Refunded' : 'Partly refunded';
  if (deposit.appliedCents === 0) return 'Unapplied';
  return deposit.availableCents > 0 ? 'Partly applied' : 'Fully applied';
}

/** Deposits that can still be applied, largest remaining credit first. */
export const availableDeposits = <T extends Pick<Deposit, 'voidedAt' | 'availableCents'>>(deposits: T[] | undefined) =>
  (deposits ?? [])
    .filter((row) => !row.voidedAt && row.availableCents > 0)
    .sort((a, b) => b.availableCents - a.availableCents);

/** Default amount when applying: as much as both the deposit and the invoice balance allow. */
export const defaultApplication = (availableCents: number, balanceCents: number) =>
  Math.max(0, Math.min(availableCents, balanceCents));

/** Signed account balance in words: positive means the client owes, negative means credit on account. */
export function balanceLabel(balanceCents: number) {
  if (balanceCents > 0) return 'Client owes';
  if (balanceCents < 0) return 'Credit on account';
  return 'Settled';
}
