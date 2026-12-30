// Pure helpers for the Taxation card on Business reports.
export type TaxationBasis = 'ACCRUAL' | 'CASH';
export type TaxComponentCents = { name: string; rateBps: number; cents: number };
export type TaxationRow = {
  key: string;
  label: string;
  taxName: string | null;
  taxBps: number;
  count: number;
  taxableCents: number;
  nonTaxableCents: number;
  taxCents: number;
  totalCents: number;
  components: TaxComponentCents[];
};
export type TaxationTotals = {
  count: number;
  taxableCents: number;
  nonTaxableCents: number;
  taxCents: number;
  totalCents: number;
};
export type TaxationReport = {
  from: string;
  to: string;
  timeZone: string;
  currency: string;
  accrual: {
    rows: TaxationRow[];
    totals: TaxationTotals;
    badDebt: { rows: TaxationRow[]; totals: TaxationTotals; writtenOffCents: number };
  };
  cash: {
    rows: TaxationRow[];
    totals: TaxationTotals;
    unallocatedCents: number;
    collectedCents: number;
    received: { paymentsCents: number; refundsCents: number; depositsCents: number; entries: number };
  };
};
export type PeriodKey = 'thisMonth' | 'lastMonth' | 'thisQuarter' | 'lastQuarter' | 'thisYear' | 'lastYear' | 'custom';
export const MAX_TAXATION_DAYS = 366;

const pad = (value: number) => String(value).padStart(2, '0');
const key = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month, day));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};

/** The preset periods around a company-local day (YYYY-MM-DD): calendar months, quarters and years, inclusive. */
export function taxationPeriods(
  today: string,
): { key: Exclude<PeriodKey, 'custom'>; label: string; from: string; to: string }[] {
  const year = Number(today.slice(0, 4)),
    month = Number(today.slice(5, 7)) - 1,
    quarter = Math.floor(month / 3) * 3;
  return [
    { key: 'thisMonth', label: 'This month', from: key(year, month, 1), to: key(year, month + 1, 0) },
    { key: 'lastMonth', label: 'Last month', from: key(year, month - 1, 1), to: key(year, month, 0) },
    { key: 'thisQuarter', label: 'This quarter', from: key(year, quarter, 1), to: key(year, quarter + 3, 0) },
    { key: 'lastQuarter', label: 'Last quarter', from: key(year, quarter - 3, 1), to: key(year, quarter, 0) },
    { key: 'thisYear', label: 'This year', from: key(year, 0, 1), to: key(year, 11, 31) },
    { key: 'lastYear', label: 'Last year', from: key(year - 1, 0, 1), to: key(year - 1, 11, 31) },
  ];
}

const day = (value: string) =>
  Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) / 86_400_000;
/** Why a custom range cannot be reported, or null. */
export function rangeProblem(from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return 'Choose a start and an end date.';
  if (from > to) return 'The start date must be on or before the end date.';
  if (day(to) - day(from) + 1 > MAX_TAXATION_DAYS) return `Choose at most ${MAX_TAXATION_DAYS} days.`;
  return null;
}

export const ratePercent = (bps: number) => `${(bps / 100).toFixed(4).replace(/\.?0+$/, '')}%`;
/** A group's components are listed under it; a single rate needs no breakdown. */
export const componentRows = (row: TaxationRow) => (row.components.length > 1 ? row.components : []);
export const csvName = (basis: TaxationBasis, from: string, to: string) =>
  `taxation-${basis === 'ACCRUAL' ? 'accrual' : 'cash'}-${from}-to-${to}.csv`;
