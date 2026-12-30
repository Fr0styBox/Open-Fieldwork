// Payment terms as the settings card, client form and profile read them. Pure
// helpers; the API owns the due date rule.
export type Term = {
  key: string;
  name: string;
  rule: 'DAYS' | 'END_OF_MONTH' | 'END_OF_NEXT_MONTH';
  days: number | null;
  builtIn: boolean;
};
export type PaymentTerms = { terms: Term[]; residentialTermKey: string; commercialTermKey: string };

/** "30 days", "Same day" or "Last day of the month" for the terms table. */
export function termLength(term: Term) {
  if (term.rule === 'END_OF_MONTH') return 'Last day of the month';
  if (term.rule === 'END_OF_NEXT_MONTH') return 'Last day of next month';
  return term.days ? `${term.days} ${term.days === 1 ? 'day' : 'days'}` : 'Same day';
}

/** The term a client follows and how the profile names it: its own, or "Residential default (Due upon receipt)". */
export function clientTermLabel(
  settings: PaymentTerms,
  client: { paymentTermKey?: string | null; companyNamePrimary?: boolean },
) {
  const find = (key?: string | null) => settings.terms.find((term) => term.key === key);
  const own = find(client.paymentTermKey);
  if (own) return own.name;
  const commercial = !!client.companyNamePrimary;
  const fallback = find(commercial ? settings.commercialTermKey : settings.residentialTermKey) ?? settings.terms[0];
  return `${commercial ? 'Commercial' : 'Residential'} default (${fallback?.name ?? 'Due upon receipt'})`;
}

/** A new term's days typed in the settings card: a whole number from 0 to 365, else null. */
export function termDays(text: string) {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days <= 365 ? days : null;
}
