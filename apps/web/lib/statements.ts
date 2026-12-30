// Client statements. Pure helpers for the dialog; unit-tested.
export type StatementRange = 'LIFETIME' | 'SINCE_ZERO' | 'FROM';
export type StatementLine = {
  date: string;
  kind: 'INITIAL_BALANCE' | 'INVOICE' | 'PAYMENT' | 'CLIENT_PAYMENT' | 'DEPOSIT' | 'BAD_DEBT' | 'REFUND';
  description: string;
  chargeCents: number;
  creditCents: number;
  balanceCents: number;
};
export type Statement = {
  /** The company's line order and disclaimer (Work Settings). */ order?: 'NEWEST_FIRST' | 'OLDEST_FIRST';
  disclaimer?: string | null;
  range: StatementRange;
  from: string | null;
  generatedAt: string;
  periodStart: string | null;
  openingCents: number;
  closingCents: number;
  closingLabel: string;
  totals: { chargeCents: number; creditCents: number };
  lines: StatementLine[];
  client: { name: string };
};
export const ranges: [StatementRange, string][] = [
  ['LIFETIME', 'Full account history'],
  ['SINCE_ZERO', 'Since the last zero balance'],
  ['FROM', 'From a date'],
];

/** Query for the statement routes; a "from" range without a date asks for one first. */
export function statementQuery(range: StatementRange, from: string) {
  if (range === 'FROM' && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return null;
  return new URLSearchParams(range === 'FROM' ? { range, from } : { range }).toString();
}

/** Download name matching the API's, e.g. statement-larch-office-2026-10-16.pdf. */
export function statementFilename(clientName: string, today: string) {
  const slug =
    clientName
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, '-')
      .slice(0, 40) || 'client';
  return `statement-${slug}-${today}.pdf`;
}
