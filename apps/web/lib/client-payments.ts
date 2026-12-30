// Recording one payment for several invoices. The API validates and is authoritative; these
// pure helpers shape the dialog: amounts default to each balance, the total follows the selection. Unit-tested.
export type OpenInvoice = { id: string; number: number; balanceCents: number };
export type ClientPaymentView = {
  id: string;
  amountCents: number;
  method: string;
  reference: string | null;
  createdAt: string;
  recordedBy: { id: string; name: string } | null;
  allocations: {
    paymentId: string;
    invoiceId: string;
    invoiceNumber: number;
    invoiceTitle: string;
    amountCents: number;
  }[];
};
export type Selection = Record<string, { selected: boolean; amount: string }>;

/** Every open invoice starts unselected with its full balance as the amount. */
export function initialSelection(invoices: OpenInvoice[]): Selection {
  return Object.fromEntries(
    invoices.map((invoice) => [invoice.id, { selected: false, amount: (invoice.balanceCents / 100).toFixed(2) }]),
  );
}

/** Currency text to whole cents, or null when it is not a positive amount with at most two decimals. */
export function toCents(text: string) {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const cents = Math.round(Number(trimmed) * 100);
  return cents > 0 ? cents : null;
}

/** Allocations for the selected invoices, the total, and the first problem to show (null when it can be saved). */
export function allocationPlan(invoices: OpenInvoice[], selection: Selection) {
  const rows = invoices
    .filter((invoice) => selection[invoice.id]?.selected)
    .map((invoice) => ({ invoice, cents: toCents(selection[invoice.id].amount) }));
  const problem = !rows.length
    ? 'Select at least one invoice.'
    : rows.find((row) => row.cents === null)
      ? `Enter a positive amount for invoice #${rows.find((row) => row.cents === null)!.invoice.number}.`
      : rows.find((row) => row.cents! > row.invoice.balanceCents)
        ? `Invoice #${rows.find((row) => row.cents! > row.invoice.balanceCents)!.invoice.number} has a smaller balance.`
        : null;
  const allocations = rows
    .filter((row) => row.cents !== null)
    .map((row) => ({ invoiceId: row.invoice.id, amountCents: row.cents! }));
  return { allocations, totalCents: allocations.reduce((sum, row) => sum + row.amountCents, 0), problem };
}

/** Selects every open invoice at its current amount, or clears the selection. */
export function selectAll(selection: Selection, selected: boolean): Selection {
  return Object.fromEntries(Object.entries(selection).map(([id, row]) => [id, { ...row, selected }]));
}
