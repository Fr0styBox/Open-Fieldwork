import type { InvoicingRef } from './invoicing-types';

export type BatchSelection =
  | { jobId: string; kind: 'ONE_OFF'; reminders?: InvoicingRef[] }
  | {
      jobId: string;
      kind: 'PER_VISIT';
      reminders?: InvoicingRef[];
      visitIds?: string[];
      completeVisits?: { id: string; completeAnyway: boolean }[];
    }
  | {
      jobId: string;
      kind: 'FIXED_PERIOD';
      periods: { periodStart: string; periodEnd: string; reminders?: InvoicingRef[] }[];
    };
export type BatchInput = {
  selectionMode: 'DUE_REMINDERS' | 'EXPLICIT_JOBS' | 'CLIENT_JOBS';
  clientId?: string;
  selections: BatchSelection[];
  dueAt?: string;
};
export type BatchTotals = { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number };
export type InvoiceServiceAddress = { name: string; address: string; city: string | null; postalCode: string | null };
export type BatchRecipient = { name: string; email: string; source: 'PRIMARY' | 'CONTACT'; contactId?: string };
export type BatchCharge = BatchTotals & {
  key: string;
  jobId: string;
  jobNumber: number;
  propertyId: string | null;
  serviceAddress: InvoiceServiceAddress | null;
  kind: 'WHOLE_JOB' | 'PER_VISIT' | 'FIXED_PERIOD';
  taxBps: number;
  periodStart: string | null;
  periodEnd: string | null;
  visitIds: string[];
};
export type BatchLine = {
  chargeKey: string;
  jobId: string;
  jobNumber: number;
  name: string;
  quantity: number;
  unitPriceCents: number;
  unitCostCents: number;
  taxable: boolean;
  totalCents: number;
  sourceVisitId: string | null;
  serviceDate: string | null;
};
export type BatchVisit = {
  id: string;
  jobId: string;
  startAt: string;
  endAt: string;
  status: string;
  reserved: boolean;
  selected: boolean;
  willComplete: boolean;
  checklist: {
    complete: boolean;
    checklists: {
      id: string;
      templateName: string;
      requiredCount: number;
      answeredRequiredCount: number;
      missingRequired: { fieldId: string; label: string }[];
    }[];
  } | null;
};
export type BatchGroup = {
  groupId: string;
  client: { id: string; name: string };
  taxBps: number;
  /** the jobs' named tax, when they share it. */ taxName?: string | null;
  sourceJobs: { id: string; number: number; propertyId: string | null; serviceAddress: InvoiceServiceAddress | null }[];
  charges: BatchCharge[];
  lineItems: BatchLine[];
  totals: BatchTotals;
  plannedRecipients: BatchRecipient[];
  excludedRecipients: { recipient: BatchRecipient; reason: 'NOT_AUTHORIZED_FOR_ALL_PROPERTIES' }[];
};
export type BatchPreview = {
  eligible: boolean;
  reasons: { code: string; message: string; jobId?: string; visitId?: string }[];
  previewToken: string | null;
  groups: BatchGroup[];
  visits: BatchVisit[];
  reminderResolutions: { id: string; jobId: string; willResolve: boolean; reason: string | null }[];
  completionWarnings: { visitId: string; requiresOverride: boolean }[];
  limits: {
    jobs: number;
    charges: number;
    invoices: number;
    visits: number;
    visitsPerJob: number;
    linesPerInvoice: number;
    lines: number;
    reminders: number;
  };
};
export type BatchResult = {
  batchId: string;
  createdAt: string;
  invoices: { id: string; number: number; clientId: string; totalCents: number; sourceJobIds: string[] }[];
  resolvedReminderIds: string[];
  retainedReminderIds: string[];
  completedVisitIds: string[];
};
export type InvoiceSourceJob = BatchTotals & {
  jobId: string;
  jobNumber: number | null;
  propertyId: string | null;
  serviceAddress: InvoiceServiceAddress | null;
  snapshotOrigin: string;
  charges: (BatchTotals & {
    id: string;
    kind: string;
    taxBps: number;
    periodStart: string | null;
    periodEnd: string | null;
  })[];
};
export type PublicInvoiceSource = Omit<InvoiceSourceJob, 'jobId' | 'propertyId' | 'charges'> & {
  charges: Omit<InvoiceSourceJob['charges'][number], 'id'>[];
};
/** LATE_PAYMENT, a scheduled job whose installment invoice is past due (display only). */
export type ClientInvoiceCategory = 'REQUIRES_INVOICING' | 'ACTION_REQUIRED' | 'LATE_PAYMENT';
export type ClientDueReminder = InvoicingRef & {
  dueDate: string;
  coverage: 'JOB' | 'VISIT' | 'PERIOD';
  periodStart: string | null;
  periodEnd: string | null;
};
export type ClientInvoiceJob = {
  id: string;
  number: number;
  title: string;
  status: string;
  propertyId: string | null;
  serviceAddress: InvoiceServiceAddress | null;
  billingBasis: 'MANUAL' | 'PER_VISIT' | 'FIXED_PERIOD';
  recurring: boolean;
  totalCents: number | null;
  dueReminders: ClientDueReminder[];
  lateVisitCount: number;
  completedUnbilledVisitCount: number;
  lastVisitAt: string | null;
  latePaymentInvoices?: number[];
  category: ClientInvoiceCategory;
  selection: BatchSelection | null;
  unavailableReason: string | null;
};
export type ClientInvoiceOptions = {
  client: { id: string; name: string };
  items: ClientInvoiceJob[];
  truncated: boolean;
  today: string;
  companyTimeZone: string;
  limits: { jobs: number };
};
