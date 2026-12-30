import { z } from 'zod';
import { calendarDate } from '../time/time-input';

// A statement of a client's account — issued invoices raise the balance; payments, deposits
// received and bad-debt write-offs lower it — for the client's lifetime, since the last zero balance, or from a date.
// Pure rules, unit-tested; the closing balance equals the profile's signed balance.
export const statementInput = z
  .object({
    range: z.enum(['LIFETIME', 'SINCE_ZERO', 'FROM']).default('LIFETIME'),
    from: calendarDate.optional(),
  })
  .strict()
  .refine((value) => value.range !== 'FROM' || !!value.from, {
    message: 'Choose the first day of the statement',
    path: ['from'],
  });
export type StatementInput = z.infer<typeof statementInput>;

export type StatementEntry = {
  at: Date;
  key: string;
  kind: 'INITIAL_BALANCE' | 'INVOICE' | 'PAYMENT' | 'CLIENT_PAYMENT' | 'DEPOSIT' | 'BAD_DEBT' | 'REFUND';
  description: string;
  chargeCents: number;
  creditCents: number;
};
export type StatementLine = StatementEntry & { balanceCents: number };

/** Chronological lines with a running balance; ties keep charges before credits so a same-day payment never shows below zero first. */
export function runningLines(entries: StatementEntry[]) {
  const ordered = [...entries].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || b.chargeCents - a.chargeCents || a.key.localeCompare(b.key),
  );
  let balance = 0;
  return ordered.map((entry) => ({ ...entry, balanceCents: (balance += entry.chargeCents - entry.creditCents) }));
}

/**
 * Selects the statement period. SINCE_ZERO starts after the last line (before the final one) that brought the balance
 * to zero; FROM starts at a company-local day and carries the earlier balance forward as the opening balance.
 */
export function selectPeriod(lines: StatementLine[], range: StatementInput['range'], fromInstant: Date | null) {
  let start = 0;
  if (range === 'SINCE_ZERO') {
    for (let index = lines.length - 2; index >= 0; index--)
      if (lines[index].balanceCents === 0) {
        start = index + 1;
        break;
      }
  } else if (range === 'FROM' && fromInstant) {
    start = lines.findIndex((line) => line.at.getTime() >= fromInstant.getTime());
    if (start < 0) start = lines.length;
  }
  const openingCents = start > 0 ? lines[start - 1].balanceCents : 0;
  const shown = lines.slice(start);
  const closingCents = lines.length ? lines[lines.length - 1].balanceCents : 0;
  return {
    openingCents,
    lines: shown,
    closingCents,
    totals: {
      chargeCents: shown.reduce((sum, line) => sum + line.chargeCents, 0),
      creditCents: shown.reduce((sum, line) => sum + line.creditCents, 0),
    },
    periodStart: shown[0]?.at ?? fromInstant ?? null,
  };
}

/** Plain words for the closing balance. */
export const balanceWording = (cents: number) =>
  cents > 0 ? 'Balance due' : cents < 0 ? 'Credit on account' : 'Nothing owed';
