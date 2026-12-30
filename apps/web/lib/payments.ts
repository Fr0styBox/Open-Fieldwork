// Money received from invoice payments, payments for several invoices and
// deposits. Pure helpers for date presets, the query string and row labels; unit-tested.
/** ONLINE is an online payment that did not succeed (pending, review, failed, cancelled, expired). */
export type OnlineState = 'PENDING' | 'REVIEW' | 'FAILED' | 'CANCELED' | 'EXPIRED';
export type LedgerRow = {
  kind: 'PAYMENT' | 'DEPOSIT' | 'REFUND' | 'ONLINE';
  multiInvoice: boolean;
  /** Paid online, and through the test gateway */ online?: boolean;
  test?: boolean;
  id: string;
  clientId: string;
  clientName: string;
  receivedAt: string;
  method: string;
  reference: string | null;
  amountCents: number;
  status: 'RECORDED' | 'VOIDED' | 'REFUNDED' | OnlineState;
  quoteId: string | null;
  quoteNumber: number | null;
  appliedTo: { invoiceId: string; number: number; amountCents: number }[];
};
export type Ledger = {
  items: LedgerRow[];
  total: number;
  limit: number;
  offset: number;
  totals: {
    recordedCents: number;
    voidedCents: number;
    refundedCents?: number;
    pendingCents?: number;
    reviewCents?: number;
  };
  timeZone: string;
};
export type Preset = 'ALL' | 'THIS_MONTH' | 'LAST_MONTH' | 'LAST_30' | 'THIS_YEAR' | 'LAST_12_MONTHS' | 'CUSTOM';
export type Filters = {
  search: string;
  kind: '' | 'PAYMENT' | 'DEPOSIT' | 'REFUND' | 'ONLINE';
  status: '' | 'RECORDED' | 'VOIDED' | 'REFUNDED' | OnlineState;
  method: string;
  preset: Preset;
  from: string;
  to: string;
};
export const presets: [Preset, string][] = [
  ['ALL', 'All dates'],
  ['THIS_MONTH', 'This month'],
  ['LAST_MONTH', 'Last month'],
  ['LAST_30', 'Last 30 days'],
  ['THIS_YEAR', 'This year'],
  ['LAST_12_MONTHS', 'Last 12 months'],
  ['CUSTOM', 'Custom range'],
];

const pad = (value: number) => String(value).padStart(2, '0');
const iso = (date: Date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
const day = (text: string) => new Date(`${text}T00:00:00Z`);

/** Inclusive company-local dates for a preset, from today's company-local date (YYYY-MM-DD). */
export function presetRange(
  preset: Preset,
  today: string,
  custom: { from: string; to: string } = { from: '', to: '' },
) {
  const now = day(today),
    year = now.getUTCFullYear(),
    month = now.getUTCMonth();
  switch (preset) {
    case 'THIS_MONTH':
      return { from: iso(new Date(Date.UTC(year, month, 1))), to: today };
    case 'LAST_MONTH':
      return { from: iso(new Date(Date.UTC(year, month - 1, 1))), to: iso(new Date(Date.UTC(year, month, 0))) };
    case 'LAST_30':
      return { from: iso(new Date(now.getTime() - 29 * 86_400_000)), to: today };
    case 'THIS_YEAR':
      return { from: `${year}-01-01`, to: today };
    case 'LAST_12_MONTHS':
      return { from: iso(new Date(Date.UTC(year - 1, month, now.getUTCDate() + 1))), to: today };
    case 'CUSTOM':
      return { from: custom.from, to: custom.to };
    default:
      return { from: '', to: '' };
  }
}

/** The API query for the current filters and page. */
export function ledgerQuery(filters: Filters, today: string, page: number, pageSize = 25) {
  const range = presetRange(filters.preset, today, filters);
  const query = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize) });
  if (filters.search.trim()) query.set('search', filters.search.trim());
  for (const key of ['kind', 'status', 'method'] as const) if (filters[key]) query.set(key, filters[key]);
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  return query.toString();
}

/** What a row paid for, in words. */
export function appliedLabel(row: Pick<LedgerRow, 'kind' | 'multiInvoice' | 'appliedTo' | 'quoteNumber'>) {
  const invoices = row.appliedTo.map((item) => `#${item.number}`).join(', ');
  if (row.kind === 'PAYMENT') return row.multiInvoice ? `Invoices ${invoices}` : `Invoice ${invoices}`;
  // An online payment the client started that did not succeed, for an invoice or a quote's deposit.
  if (row.kind === 'ONLINE')
    return row.appliedTo.length
      ? `Online payment · invoice ${invoices}`
      : `Online deposit · quote #${row.quoteNumber ?? '—'}`;
  // A refund of a payment on an invoice; deposit credit returned (no invoice).
  if (row.kind === 'REFUND')
    return row.appliedTo.length
      ? `Refund · invoice ${invoices}`
      : `Refund · ${row.quoteNumber ? `deposit for quote #${row.quoteNumber}` : 'deposit on account'}`;
  const source = row.quoteNumber ? `Deposit for quote #${row.quoteNumber}` : 'Deposit on account';
  return row.appliedTo.length ? `${source} · applied to ${invoices}` : source;
}

/** A row's status badge: Recorded (green), Voided (red) or Refunded (amber); online states too. */
const badges: Record<LedgerRow['status'], { tone: string; label: string }> = {
  RECORDED: { tone: 'green', label: 'Recorded' },
  VOIDED: { tone: 'red', label: 'Voided' },
  REFUNDED: { tone: 'amber', label: 'Refunded' },
  PENDING: { tone: 'amber', label: 'Pending' },
  REVIEW: { tone: 'red', label: 'Needs review' },
  FAILED: { tone: 'red', label: 'Failed' },
  CANCELED: { tone: 'gray', label: 'Cancelled' },
  EXPIRED: { tone: 'gray', label: 'Expired' },
};
export const ledgerStatus = (status: LedgerRow['status']) => badges[status] ?? badges.RECORDED;
/** Money that was not received: online attempts that did not go through or are still open show their amount muted. */
export const notReceived = (row: Pick<LedgerRow, 'kind'>) => row.kind === 'ONLINE';
