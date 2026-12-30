// Quote salesperson, client message, contract/disclaimer and client view (what the client sees).
export type ClientView = {
  showQuantities: boolean;
  showUnitPrices: boolean;
  showLineTotals: boolean;
  showTotals: boolean;
};
/** showSignatureLine adds a line to sign on the printed quote. */
export type QuoteDetailsState = ClientView & {
  showSignatureLine: boolean;
  salespersonId: string;
  clientMessage: string;
  disclaimer: string;
  applyDisclaimerToFutureQuotes: boolean;
};
type Source = Partial<ClientView> & {
  showSignatureLine?: boolean | null;
  salespersonId?: string | null;
  clientMessage?: string | null;
  disclaimer?: string | null;
  clientView?: Partial<ClientView>;
};

export const CLIENT_MESSAGE_MAX = 4000;
export const DISCLAIMER_MAX = 5000;
export const clientViewOptions: { key: keyof ClientView; label: string }[] = [
  { key: 'showQuantities', label: 'Quantities' },
  { key: 'showUnitPrices', label: 'Unit prices' },
  { key: 'showLineTotals', label: 'Line item totals' },
  { key: 'showTotals', label: 'Totals' },
];

/** The client view of a staff or portal quote; anything not switched off is shown (invoices have none). */
export function clientViewOf(record: Source | null | undefined): ClientView {
  const view = record?.clientView ?? record ?? {};
  return {
    showQuantities: view.showQuantities !== false,
    showUnitPrices: view.showUnitPrices !== false,
    showLineTotals: view.showLineTotals !== false,
    showTotals: view.showTotals !== false,
  };
}

/** Editor state for a saved quote, or for a new quote that starts with the company's default disclaimer. */
export function quoteDetailsState(record: Source | null, defaultDisclaimer?: string | null): QuoteDetailsState {
  return {
    salespersonId: record?.salespersonId ?? '',
    clientMessage: record?.clientMessage ?? '',
    disclaimer: record ? (record.disclaimer ?? '') : (defaultDisclaimer ?? ''),
    ...clientViewOf(record),
    showSignatureLine: record?.showSignatureLine === true,
    applyDisclaimerToFutureQuotes: false,
  };
}

/** A new quote starts from the company's default disclaimer and client view. */
export function quoteDefaults(settings: {
  quoteDisclaimer?: string | null;
  quoteShowQuantities?: boolean;
  quoteShowUnitPrices?: boolean;
  quoteShowLineTotals?: boolean;
  quoteShowTotals?: boolean;
  quoteShowSignatureLine?: boolean;
}): Partial<QuoteDetailsState> {
  return {
    disclaimer: settings.quoteDisclaimer ?? '',
    showQuantities: settings.quoteShowQuantities !== false,
    showUnitPrices: settings.quoteShowUnitPrices !== false,
    showLineTotals: settings.quoteShowLineTotals !== false,
    showTotals: settings.quoteShowTotals !== false,
    showSignatureLine: settings.quoteShowSignatureLine === true,
  };
}

/** Request fields; empty texts clear the value. Only administrators may make the disclaimer the company default. */
export function quoteDetailsPayload(state: QuoteDetailsState, canApplyDefault: boolean) {
  return {
    salespersonId: state.salespersonId || null,
    clientMessage: state.clientMessage.trim() || null,
    disclaimer: state.disclaimer.trim() || null,
    showQuantities: state.showQuantities,
    showUnitPrices: state.showUnitPrices,
    showLineTotals: state.showLineTotals,
    showTotals: state.showTotals,
    showSignatureLine: state.showSignatureLine,
    ...(canApplyDefault && state.applyDisclaimerToFutureQuotes ? { applyDisclaimerToFutureQuotes: true } : {}),
  };
}

function list(items: string[]) {
  return items.length < 2 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
/** A note for staff when the client view hides something; null when the client sees everything. */
export function hiddenFromClient(record: Source | null | undefined): string | null {
  const view = clientViewOf(record);
  const hidden = clientViewOptions.filter((option) => !view[option.key]).map((option) => option.label.toLowerCase());
  return hidden.length ? `Hidden from your client: ${list(hidden)}.` : null;
}
