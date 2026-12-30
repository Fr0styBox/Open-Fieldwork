/**
 * Every invoice with chosen columns, filtered by client and by a created, issued, due or
 * paid date range. The ranges are: today, yesterday, this or last week, the last 30 days, this or last month,
 * this year, the last 12 months, all time or a custom range (company-local dates).
 */
export type InvoiceDateField = 'CREATED' | 'ISSUED' | 'DUE' | 'PAID';
export const dateFields: { value: InvoiceDateField; label: string }[] = [
  { value: 'CREATED', label: 'Created date' },
  { value: 'ISSUED', label: 'Issued date' },
  { value: 'DUE', label: 'Due date' },
  { value: 'PAID', label: 'Paid date' },
];
export const rangePresets = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['this_week', 'This week'],
  ['last_week', 'Last week'],
  ['last_30_days', 'Last 30 days'],
  ['this_month', 'This month'],
  ['last_month', 'Last month'],
  ['this_year', 'This year'],
  ['last_12_months', 'Last 12 months'],
  ['all', 'All time'],
  ['custom', 'Custom range'],
] as const;
export type RangePreset = (typeof rangePresets)[number][0];

const shift = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const monthStart = (date: string, months = 0) => {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
};
/** The dates a preset covers; all time and an unfinished custom range have none. Weeks start on `weekStartsOn` (0 Sunday). */
export function rangeFor(
  preset: RangePreset,
  today: string,
  weekStartsOn = 1,
  custom: { from: string; to: string } = { from: '', to: '' },
): { from?: string; to?: string } {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const thisWeek = shift(today, -((weekday - weekStartsOn + 7) % 7));
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: shift(today, -1), to: shift(today, -1) };
    case 'this_week':
      return { from: thisWeek, to: shift(thisWeek, 6) };
    case 'last_week':
      return { from: shift(thisWeek, -7), to: shift(thisWeek, -1) };
    case 'last_30_days':
      return { from: shift(today, -29), to: today };
    case 'this_month':
      return { from: monthStart(today), to: shift(monthStart(today, 1), -1) };
    case 'last_month':
      return { from: monthStart(today, -1), to: shift(monthStart(today), -1) };
    case 'this_year':
      return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case 'last_12_months': {
      const start = new Date(`${today}T00:00:00Z`);
      start.setUTCFullYear(start.getUTCFullYear() - 1);
      return { from: shift(start.toISOString().slice(0, 10), 1), to: today };
    }
    case 'custom':
      return custom.from && custom.to ? { from: custom.from, to: custom.to } : {};
    default:
      return {};
  }
}
/** Why a custom range cannot be used yet, or null. */
export function customProblem(preset: RangePreset, custom: { from: string; to: string }) {
  if (preset !== 'custom') return null;
  if (!custom.from || !custom.to) return 'Choose a start and an end date.';
  return custom.from > custom.to ? 'The start date must be on or before the end date.' : null;
}

/** The overview's invoice types (each filters the list); Bad debt is the Bad debt report. */
export type StatusGroup = 'DRAFT' | 'AWAITING_PAYMENT' | 'PAST_DUE' | 'PAID' | 'BAD_DEBT' | 'VOID';
export const statusGroups: { value: StatusGroup; label: string }[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'AWAITING_PAYMENT', label: 'Awaiting payment' },
  { value: 'PAST_DUE', label: 'Past due' },
  { value: 'PAID', label: 'Paid' },
  { value: 'BAD_DEBT', label: 'Bad debt' },
  { value: 'VOID', label: 'Void' },
];

/** The report's query string. */
export function reportQuery(
  filters: { dateField: InvoiceDateField; clientId: string; status?: StatusGroup | '' },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ dateField: filters.dateField });
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (filters.clientId) query.set('clientId', filters.clientId);
  if (filters.status) query.set('status', filters.status);
  return `?${query.toString()}`;
}
/** The CSV path: the chosen columns, or every column. */
export const csvPath = (query: string, columns: string[] | null) =>
  `reports/invoices/csv${query}${columns ? `&columns=${encodeURIComponent(columns.join(','))}` : ''}`;

/** Shown until the viewer chooses others. */
export const defaultColumns = ['clientName', 'subject', 'status', 'issuedDate', 'dueDate', 'total', 'balance'];
/** Keeps chosen columns that still exist, in the report's order; none left falls back to the defaults. */
export function visibleColumns(
  chosen: string[] | null,
  available: { key: string }[],
  defaults: string[] = defaultColumns,
) {
  const keys = available.map((column) => column.key).filter((key) => (chosen ?? defaults).includes(key));
  return keys.length ? keys : available.map((column) => column.key).filter((key) => defaults.includes(key));
}
export const MONEY_COLUMNS: Record<
  string,
  'totalCents' | 'balanceCents' | 'depositCents' | 'discountCents' | 'taxCents'
> = {
  total: 'totalCents',
  balance: 'balanceCents',
  deposit: 'depositCents',
  discount: 'discountCents',
  taxAmount: 'taxCents',
};
export const DATE_COLUMNS = ['createdDate', 'issuedDate', 'dueDate', 'paidDate'];

/** Client Balance Summary: its date ranges. */
export const balancePresets = [
  ['this_year', 'This year'],
  ['last_12_months', 'Last 12 months'],
  ['all', 'All time'],
  ['custom', 'Custom range'],
] as const;
export type BalanceShow = 'ALL' | 'OWING' | 'CREDIT';
export function balanceQuery(show: BalanceShow, range: { from?: string; to?: string }) {
  const query = new URLSearchParams();
  if (show !== 'ALL') query.set('show', show);
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** The ranges for when leads were created. */
export const leadSourcePresets = [
  ['last_week', 'Last week'],
  ['last_30_days', 'Last 30 days'],
  ['last_month', 'Last month'],
  ['this_year', 'This year'],
  ['last_12_months', 'Last 12 months'],
  ['all', 'All time'],
  ['custom', 'Custom range'],
] as const;

/** The six quote statuses of the overview, which also filter the report. */
export type QuoteStatus = 'DRAFT' | 'AWAITING_RESPONSE' | 'CHANGES_REQUESTED' | 'APPROVED' | 'CONVERTED' | 'ARCHIVED';
export const quoteStatuses: { value: QuoteStatus; label: string }[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'AWAITING_RESPONSE', label: 'Awaiting response' },
  { value: 'CHANGES_REQUESTED', label: 'Changes requested' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'CONVERTED', label: 'Converted' },
  { value: 'ARCHIVED', label: 'Archived' },
];
export type QuoteDateField = 'DRAFTED' | 'APPROVED' | 'CONVERTED';
export const quoteDateFields: { value: QuoteDateField; label: string }[] = [
  { value: 'DRAFTED', label: 'Drafted within' },
  { value: 'APPROVED', label: 'Approved within' },
  { value: 'CONVERTED', label: 'Converted within' },
];
export const quoteDefaultColumns = ['clientName', 'title', 'status', 'salesperson', 'sentDate', 'total'];
export const QUOTE_MONEY_COLUMNS: Record<
  string,
  'subtotalCents' | 'totalCents' | 'discountCents' | 'requiredDepositCents' | 'collectedDepositCents'
> = {
  subtotal: 'subtotalCents',
  total: 'totalCents',
  discount: 'discountCents',
  requiredDeposit: 'requiredDepositCents',
  collectedDeposit: 'collectedDepositCents',
};
export const QUOTE_DATE_COLUMNS = [
  'draftedDate',
  'sentDate',
  'changesRequestedDate',
  'approvedDate',
  'convertedDate',
  'archivedDate',
];
/** The quotes report's query string. */
export function quotesQuery(
  filters: { dateField: QuoteDateField; clientId: string; salespersonId: string; status: QuoteStatus | '' },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ dateField: filters.dateField });
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (filters.clientId) query.set('clientId', filters.clientId);
  if (filters.salespersonId) query.set('salespersonId', filters.salespersonId);
  if (filters.status) query.set('status', filters.status);
  return `?${query.toString()}`;
}
/** "25%", "66.7%", or "—" when nothing was sent. */
export const conversionLabel = (ratePercent: number | null) => (ratePercent === null ? '—' : `${ratePercent}%`);

/** Request statuses for the overview and filter. */
export type RequestStatus = 'NEW' | 'ASSESSMENT' | 'ASSESSMENT_COMPLETED' | 'CONVERTED' | 'ARCHIVED';
export const requestStatuses: { value: RequestStatus; label: string }[] = [
  { value: 'NEW', label: 'New' },
  { value: 'ASSESSMENT', label: 'Assessment scheduled' },
  { value: 'ASSESSMENT_COMPLETED', label: 'Assessment completed' },
  { value: 'CONVERTED', label: 'Converted' },
  { value: 'ARCHIVED', label: 'Archived' },
];
export type RequestDateField = 'CREATED' | 'ASSESSMENT';
export const requestDateFields: { value: RequestDateField; label: string }[] = [
  { value: 'CREATED', label: 'Created within' },
  { value: 'ASSESSMENT', label: 'Assessment within' },
];
export const requestDefaultColumns = ['clientName', 'title', 'assessment', 'assignedTo', 'status'];
/** The requests report's query string. */
export function requestsQuery(
  filters: { dateField: RequestDateField; clientId: string; status: RequestStatus | '' },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ dateField: filters.dateField });
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (filters.clientId) query.set('clientId', filters.clientId);
  if (filters.status) query.set('status', filters.status);
  return `?${query.toString()}`;
}

/** Start within a range, or unscheduled; client, line item, completion and assignee filters. */
export type VisitDateMode = 'START' | 'UNSCHEDULED';
export type VisitCompleted = 'ALL' | 'YES' | 'NO';
export const visitDefaultColumns = [
  'date',
  'title',
  'clientName',
  'assignedTo',
  'completed',
  'oneOffValue',
  'visitBasedValue',
];
export const VISIT_MONEY_COLUMNS: Record<string, 'oneOffCents' | 'visitBasedCents'> = {
  oneOffValue: 'oneOffCents',
  visitBasedValue: 'visitBasedCents',
};
/** The visits report's query string; an unscheduled report has no dates. */
export function visitsQuery(
  filters: { dateMode: VisitDateMode; clientId: string; item: string; completed: VisitCompleted; assignedTo: string },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ dateMode: filters.dateMode });
  if (filters.dateMode === 'START' && range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (filters.clientId) query.set('clientId', filters.clientId);
  if (filters.item) query.set('item', filters.item);
  if (filters.completed !== 'ALL') query.set('completed', filters.completed);
  if (filters.assignedTo) query.set('assignedTo', filters.assignedTo);
  return `?${query.toString()}`;
}
/** Seconds as HH:mm, as timesheets show time. */
export function trackedLabel(seconds: number) {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Which jobs the dates pick, and the columns shown until the viewer chooses. */
export type OneOffDateField = 'SCHEDULED_VISITS' | 'SCHEDULED_START' | 'CREATED' | 'CLOSED' | 'UNSCHEDULED';
export const oneOffDateFields: { value: OneOffDateField; label: string }[] = [
  { value: 'SCHEDULED_VISITS', label: 'Scheduled visits within' },
  { value: 'SCHEDULED_START', label: 'Scheduled start within' },
  { value: 'CREATED', label: 'Job created' },
  { value: 'CLOSED', label: 'Closed within' },
  { value: 'UNSCHEDULED', label: 'Unscheduled visits' },
];
/** Profit columns show only for viewers with Job costing (the report leaves them out otherwise). */
export const oneOffDefaultColumns = [
  'createdDate',
  'clientName',
  'title',
  'scheduleStartDate',
  'closedDate',
  'totalRevenue',
  'profit',
  'profitPercent',
];
export const JOB_DATE_COLUMNS = ['createdDate', 'scheduleStartDate', 'closedDate', 'scheduleEndDate'];
export const JOB_MONEY_COLUMNS: Record<string, 'totalRevenueCents' | 'quoteDiscountCents' | 'totalCents'> = {
  totalRevenue: 'totalRevenueCents',
  quoteDiscount: 'quoteDiscountCents',
  total: 'totalCents',
};
export const COSTING_MONEY_COLUMNS: Record<
  string,
  'expensesCents' | 'laborCents' | 'lineItemCostCents' | 'totalCostCents' | 'profitCents'
> = {
  expensesTotal: 'expensesCents',
  laborCost: 'laborCents',
  lineItemCost: 'lineItemCostCents',
  totalCosts: 'totalCostCents',
  profit: 'profitCents',
};
/** The one-off jobs report's query string; unscheduled visits have no dates. */
export function oneOffJobsQuery(
  filters: { dateField: OneOffDateField; clientId: string },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ dateField: filters.dateField });
  if (filters.dateField !== 'UNSCHEDULED' && range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (filters.clientId) query.set('clientId', filters.clientId);
  return `?${query.toString()}`;
}
/** "55.4%", or "—" without revenue. */
export const profitPercentLabel = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : `${value}%`;

/** Billing type, active or closed, and when the job started. */
export type RecurringBilling = 'ALL' | 'PER_VISIT' | 'FIXED_PERIOD';
export type RecurringActive = 'ALL' | 'ACTIVE' | 'CLOSED';
export const recurringDefaultColumns = [
  'title',
  'clientName',
  'billingType',
  'visitsAssignedTo',
  'total',
  'completedVisits',
  'scheduleStartDate',
  'scheduleEndDate',
];
/** The recurring jobs report's query string. */
export function recurringJobsQuery(
  filters: { billing: RecurringBilling; active: RecurringActive; clientId: string },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ billing: filters.billing, active: filters.active });
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (filters.clientId) query.set('clientId', filters.clientId);
  return `?${query.toString()}`;
}

/** Leads or active clients, with or without a lead source, by when they were added. */
export type ClientReportStatus = 'ALL' | 'ACTIVE' | 'LEAD';
export type ClientLeadSourceFilter = 'ALL' | 'WITH' | 'WITHOUT';
export const clientDefaultColumns = [
  'status',
  'leadSource',
  'sentQuotes',
  'sentQuotesValue',
  'jobs',
  'jobsValue',
  'sentInvoicesValue',
  'conversionRate',
];
export const CLIENT_MONEY_COLUMNS: Record<string, 'sentQuotesCents' | 'jobsCents' | 'sentInvoicesCents'> = {
  sentQuotesValue: 'sentQuotesCents',
  jobsValue: 'jobsCents',
  sentInvoicesValue: 'sentInvoicesCents',
};
/** The clients report's query string. */
export function clientsReportQuery(
  filters: { status: ClientReportStatus; leadSource: ClientLeadSourceFilter },
  range: { from?: string; to?: string },
) {
  const query = new URLSearchParams({ status: filters.status, leadSource: filters.leadSource });
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  return `?${query.toString()}`;
}

/** Its date ranges (by visit date). */
export const productivityPresets = [
  ['last_week', 'Last week'],
  ['last_30_days', 'Last 30 days'],
  ['last_month', 'Last month'],
  ['this_year', 'This year'],
  ['last_12_months', 'Last 12 months'],
  ['all', 'All time'],
  ['custom', 'Custom range'],
] as const;
export const productivityDefaultColumns = [
  'visits',
  'jobRevenue',
  'jobTime',
  'generalTime',
  'totalTime',
  'jobProductivity',
  'overallProductivity',
];
/** The team productivity report's path (or its CSV's), with the chosen columns for a CSV. */
export function productivityPath(path: string, range: { from?: string; to?: string }, columns: string[] | null = null) {
  const query = new URLSearchParams();
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (columns) query.set('columns', columns.join(','));
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** The "Sent within" ranges, including the last 90 days. */
export const communicationPresets = [
  ['this_week', 'This week'],
  ['this_month', 'This month'],
  ['last_12_months', 'Last 12 months'],
  ['last_30_days', 'Last 30 days'],
  ['last_90_days', 'Last 90 days'],
  ['this_year', 'This calendar year'],
  ['custom', 'A custom range'],
] as const;
export type CommunicationPreset = (typeof communicationPresets)[number][0];
export function communicationRange(
  preset: CommunicationPreset,
  today: string,
  weekStartsOn = 1,
  custom: { from: string; to: string } = { from: '', to: '' },
) {
  if (preset === 'last_90_days') {
    const start = new Date(`${today}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 89);
    return { from: start.toISOString().slice(0, 10), to: today };
  }
  return rangeFor(preset, today, weekStartsOn, custom);
}
/** The communications report's path (or its CSV's), with the chosen columns for a CSV. */
export function communicationsPath(
  path: string,
  range: { from?: string; to?: string },
  columns: string[] | null = null,
) {
  const query = new URLSearchParams();
  if (range.from && range.to) {
    query.set('from', range.from);
    query.set('to', range.to);
  }
  if (columns) query.set('columns', columns.join(','));
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}
