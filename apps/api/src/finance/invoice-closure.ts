import { z } from 'zod';

/**
 * Bad debt: an issued or partially paid invoice with a balance can be closed as bad debt,
 * writing off exactly its remaining balance; reopening restores the issued or partially paid state.
 */
export const badDebtInput = z.object({ reason: z.string().trim().min(1).max(500).optional() }).strict();
type Closable = { status: string; totalCents: number; paidCents: number };
export const canCloseAsBadDebt = (invoice: Closable) =>
  ['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) && invoice.totalCents > invoice.paidCents;
export const reopenedStatus = (invoice: { paidCents: number }) =>
  (invoice.paidCents > 0 ? 'PARTIALLY_PAID' : 'ISSUED') as 'PARTIALLY_PAID' | 'ISSUED';
export function badDebtWriteOff(invoice: Closable) {
  if (!canCloseAsBadDebt(invoice)) throw new Error('Only issued invoices with a balance can be closed as bad debt');
  return invoice.totalCents - invoice.paidCents;
}

/**
 * Void: cancels an unpaid invoice that was a mistake, keeping it read-only for history.
 * Open Fieldwork limits it to invoices without recorded payments: unpaid drafts and issued
 * invoices, and invoices paid only through applied deposits, which voiding releases back to client credit.
 * Invoices with recorded payments and bad-debt invoices keep their financial record.
 */
export const voidReasons = ['DUPLICATE', 'CREATED_IN_ERROR', 'CLIENT_REQUEST'] as const;
export const voidInput = z.object({ reason: z.enum(voidReasons) }).strict();
export const canVoid = (invoice: { status: string; paidCents: number; depositCents?: number }) => {
  const deposits = invoice.depositCents ?? 0;
  if (invoice.paidCents !== deposits) return false;
  return (
    ['DRAFT', 'ISSUED'].includes(invoice.status) ||
    (['PARTIALLY_PAID', 'PAID'].includes(invoice.status) && deposits > 0)
  );
};

/** Delete: only a draft never issued (marking a draft as sent issues it). */
export const deletableDraft = (invoice: { status: string; issuedAt: Date | string | null }) =>
  invoice.status === 'DRAFT' && !invoice.issuedAt;
