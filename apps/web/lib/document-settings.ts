// The settings, wording and invoice client view. Pure helpers.
export type DocumentSettings = {
  quoteAsEstimate: boolean;
  quoteShowQuantities: boolean;
  quoteShowUnitPrices: boolean;
  quoteShowLineTotals: boolean;
  quoteShowTotals: boolean;
  quoteShowSignatureLine: boolean;
  quoteDepositText: string | null;
  jobShowSignatureLine: boolean;
  invoiceShowQuantities: boolean;
  invoiceShowUnitPrices: boolean;
  invoiceShowLineTotals: boolean;
  invoiceShowLateStamp: boolean;
  invoiceShowAccountBalance: boolean;
  invoiceShowPaidDate: boolean;
  invoicePaymentStub: boolean;
};
type Flag = Exclude<keyof DocumentSettings, 'quoteDepositText'>;
export type InvoiceView = {
  showQuantities: boolean;
  showUnitPrices: boolean;
  showLineTotals: boolean;
  showLateStamp: boolean;
  showAccountBalance: boolean;
};

/** The settings card: each tab's checkboxes with their labels. */
export const documentTabs: {
  key: 'quotes' | 'invoices' | 'jobs';
  label: string;
  flags: { key: Flag; label: string; hint?: string }[];
}[] = [
  {
    key: 'quotes',
    label: 'Quotes',
    flags: [
      { key: 'quoteAsEstimate', label: 'Refer to “Quote” as “Estimate”', hint: 'In the client hub, PDFs and emails.' },
      { key: 'quoteShowQuantities', label: 'Show quantities on line items' },
      { key: 'quoteShowUnitPrices', label: 'Show unit prices on line items' },
      { key: 'quoteShowLineTotals', label: 'Show the total of each line item' },
      { key: 'quoteShowTotals', label: 'Show totals and tax' },
      {
        key: 'quoteShowSignatureLine',
        label: 'Show a client signature line',
        hint: 'On the PDF, to sign when printed.',
      },
    ],
  },
  {
    key: 'invoices',
    label: 'Invoices',
    flags: [
      { key: 'invoiceShowQuantities', label: 'Show quantities on line items' },
      { key: 'invoiceShowUnitPrices', label: 'Show unit prices on line items' },
      { key: 'invoiceShowLineTotals', label: 'Show the total of each line item' },
      {
        key: 'invoiceShowLateStamp',
        label: 'Show a late stamp when overdue',
        hint: 'Across the PDF of an issued invoice past its due date.',
      },
      {
        key: 'invoiceShowAccountBalance',
        label: 'Show the client’s account balance',
        hint: 'All open invoices less unapplied credit.',
      },
      { key: 'invoiceShowPaidDate', label: 'Show the paid date', hint: 'On paid invoices.' },
      {
        key: 'invoicePaymentStub',
        label: 'Include a return payment stub',
        hint: 'A tear-off stub for a #8 envelope at the bottom of invoices with a balance.',
      },
    ],
  },
  {
    key: 'jobs',
    label: 'Jobs',
    flags: [
      {
        key: 'jobShowSignatureLine',
        label: 'Show a client signature line',
        hint: 'On job PDFs without a captured signature.',
      },
    ],
  },
];
export const DEPOSIT_TEXT_MAX = 1000;

/** What a settings save sends: every flag, and the deposit language (empty clears it). */
export function documentSettingsBody(checked: Partial<Record<Flag, boolean>>, depositText: string) {
  const flags = documentTabs.flatMap((tab) => tab.flags.map((flag) => flag.key));
  return {
    ...Object.fromEntries(flags.map((key) => [key, checked[key] === true])),
    quoteDepositText: depositText.trim() || null,
  };
}

/** The client-facing words for a quote. */
export function quoteWords(estimate: boolean | null | undefined) {
  return estimate
    ? { one: 'estimate', One: 'Estimate', many: 'estimates', Many: 'Estimates' }
    : { one: 'quote', One: 'Quote', many: 'quotes', Many: 'Quotes' };
}

/** The invoice client view options. */
export const invoiceViewOptions: { key: keyof InvoiceView; label: string }[] = [
  { key: 'showQuantities', label: 'Quantities' },
  { key: 'showUnitPrices', label: 'Unit prices' },
  { key: 'showLineTotals', label: 'Line item totals' },
  { key: 'showLateStamp', label: 'Late stamp when overdue' },
  { key: 'showAccountBalance', label: 'Account balance' },
];
export const invoiceViewOf = (invoice: Partial<InvoiceView>): InvoiceView => ({
  showQuantities: invoice.showQuantities !== false,
  showUnitPrices: invoice.showUnitPrices !== false,
  showLineTotals: invoice.showLineTotals !== false,
  showLateStamp: invoice.showLateStamp === true,
  showAccountBalance: invoice.showAccountBalance === true,
});
