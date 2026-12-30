import type { LineItem, Work } from './api';
export type InvoicingMode = 'NONE' | 'AFTER_VISIT' | 'ON_CLOSE' | 'MONTH_END' | 'CUSTOM';
export type InvoicingCustom = {
  unit: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  interval: number;
  weekdays?: number[];
  monthDays?: (number | 'LAST')[];
  ordinalWeekdays?: { ordinal: 1 | 2 | 3 | 4; weekday: number }[];
  months?: number[];
};
export type InvoicingPlanInput = {
  version: number;
  mode: InvoicingMode;
  startDate?: string;
  endDate?: string;
  custom?: InvoicingCustom;
  includePast?: boolean;
};
export type InvoicingStaff = { id: string; name: string; active: boolean; role: 'ADMIN' | 'OFFICE' | 'FIELD' };
export type InvoicingRef = { id: string; version: number };
export type InvoicingReminder = {
  id: string;
  version: number;
  jobId: string;
  jobNumber: number;
  jobTitle: string;
  client: { id: string; name: string };
  property: { id: string; name: string | null; address: string } | null;
  planId: string | null;
  planVersion: number | null;
  source: 'MANUAL' | 'AFTER_VISIT' | 'ON_CLOSE' | 'CALENDAR' | 'LATE_VISIT';
  dueDate: string;
  dueClass: 'FUTURE' | 'DUE' | 'OVERDUE' | null;
  companyTimeZone: string;
  coverage: 'JOB' | 'VISIT' | 'PERIOD';
  visitId: string | null;
  coverageStartDate: string | null;
  coverageEndDate: string | null;
  coverageTimeZone: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  note: string | null;
  assignee: InvoicingStaff | null;
  state: 'OPEN' | 'INVOICED' | 'DISMISSED' | 'CANCELED';
  manuallyEdited: boolean;
  invoiceId: string | null;
  invoices: { id: string; number: number }[];
  resolutionReason: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  capabilities: { canEdit: boolean; canDismiss: boolean; canInvoice: boolean };
  reasons: string[];
};
export type InvoicingPlan = {
  jobId: string;
  version: number;
  origin: 'LEGACY' | 'DEFAULT' | 'EXPLICIT';
  mode: InvoicingMode;
  startDate: string | null;
  endDate: string | null;
  /** A calendar plan with no end date, and the last reminder generated so far. */ openEnded?: boolean;
  generatedThrough?: string | null;
  custom: InvoicingCustom | null;
  timeZone: string;
  billingBasis: 'MANUAL' | 'PER_VISIT' | 'FIXED_PERIOD';
  reminders: InvoicingReminder[];
  capabilities: { canEdit: boolean };
};
export type InvoicingPlanPreview = {
  jobId: string;
  version: number;
  mode: InvoicingMode;
  timeZone: string;
  dates: {
    dueDate: string;
    coverageStartDate: string | null;
    coverageEndDate: string | null;
    periodStart: string | null;
    periodEnd: string | null;
    past: boolean;
  }[];
  retainedReminderIds: string[];
  replacedReminderIds: string[];
  warnings: string[];
};
export type InvoicingSettings = {
  version: number;
  defaultAssignee: InvoicingStaff | null;
  staff: InvoicingStaff[];
  capabilities: { canEdit: boolean };
};
export type InvoicingPage = {
  items: InvoicingReminder[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  totals: { open: number; due: number; overdue: number; invoiced: number; dismissed: number; canceled: number };
  companyTimeZone: string;
};
export type InvoicingHistory = {
  items: {
    id: string;
    action: string;
    createdAt: string;
    actor: { id: string; name: string } | null;
    before: unknown | null;
    after: unknown | null;
    reason: string | null;
  }[];
};
export type InvoicingPreview = {
  jobId: string;
  kind: 'ONE_OFF' | 'RECURRING';
  eligible: boolean;
  reasons: string[];
  createRequest: { path: string; body: Record<string, unknown> } | null;
  totals: { subtotalCents: number; discountCents: number; taxBps: number; taxCents: number; totalCents: number } | null;
  lineItems: LineItem[];
  visits: { id: string; startAt: string; status: string; reserved: boolean }[];
  resolutions: { id: string; willResolve: boolean; reason: string | null }[];
  previewToken: string | null;
};
export type InvoicingJob = Pick<Work, 'id' | 'title' | 'number' | 'status' | 'clientId' | 'billingBasis'> & {
  clientName: string;
  recurring: boolean;
};
export type InvoicingOptions = { jobs: InvoicingJob[]; hasMore: boolean };
