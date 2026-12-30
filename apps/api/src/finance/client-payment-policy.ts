import { z } from 'zod';

// One offline payment received from a client, allocated across several of their open
// invoices. Pure rules, unit-tested; the database re-checks the sum, client and method at commit.
export const paymentMethods = ['CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER'] as const;
export const clientPaymentInput = z
  .object({
    method: z.enum(paymentMethods),
    reference: z.string().trim().min(1).max(300).optional(),
    idempotencyKey: z.string().min(8).max(100),
    allocations: z
      .array(
        z
          .object({ invoiceId: z.string().min(1).max(100), amountCents: z.number().int().min(1).max(100000000) })
          .strict(),
      )
      .min(1)
      .max(50)
      .refine((rows) => new Set(rows.map((row) => row.invoiceId)).size === rows.length, 'Each invoice appears once'),
  })
  .strict();
export type ClientPaymentInput = z.infer<typeof clientPaymentInput>;

export type OpenInvoice = {
  id: string;
  number: number;
  clientId: string;
  status: string;
  totalCents: number;
  paidCents: number;
};

/** Validates every allocation against its invoice and returns the payment total; throws a plain message. */
export function planAllocations(
  clientId: string,
  invoices: OpenInvoice[],
  allocations: ClientPaymentInput['allocations'],
) {
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  for (const allocation of allocations) {
    const invoice = byId.get(allocation.invoiceId);
    if (!invoice || invoice.clientId !== clientId) throw new Error('Every invoice must belong to this client');
    if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
      throw new Error(`Invoice #${invoice.number} is not open for payment`);
    const balance = invoice.totalCents - invoice.paidCents;
    if (allocation.amountCents > balance)
      throw new Error(`The amount for invoice #${invoice.number} exceeds its balance of ${balance} cents`);
  }
  return allocations.reduce((sum, row) => sum + row.amountCents, 0);
}

/** A retry with the same key must repeat the same payment exactly (order of allocations does not matter). */
export function sameRequest(
  existing: {
    clientId: string;
    method: string;
    reference: string | null;
    allocations: { invoiceId: string; amountCents: number }[];
  },
  clientId: string,
  input: ClientPaymentInput,
) {
  const key = (rows: { invoiceId: string; amountCents: number }[]) =>
    JSON.stringify([...rows].map((row) => [row.invoiceId, row.amountCents]).sort());
  return (
    existing.clientId === clientId &&
    existing.method === input.method &&
    (existing.reference ?? null) === (input.reference ?? null) &&
    key(existing.allocations) === key(input.allocations)
  );
}
