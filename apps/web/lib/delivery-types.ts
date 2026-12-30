export type DeliveryMethod = 'EMAIL' | 'PRINT';
export type LabelFormat = 'AVERY_5160' | 'AVERY_7160' | 'ENVELOPE_10';
export type DeliveryGroup = 'DRAFT' | 'AWAITING_PAYMENT' | 'PAST_DUE';
export type DeliveryOption = {
  id: string;
  number: number;
  title: string;
  status: string;
  group: DeliveryGroup;
  client: { id: string; name: string };
  totalCents: number;
  balanceCents: number;
  dueAt: string | null;
  issuedAt: string | null;
  lastDelivery: { method: DeliveryMethod; outcome: string; createdAt: string } | null;
};
export type DeliveryOptions = {
  method: DeliveryMethod;
  groups: { group: DeliveryGroup; total: number; items: DeliveryOption[] }[];
  truncated: boolean;
  today: string;
  companyTimeZone: string;
  limits: { invoices: number };
};
export type DeliveryRecipient = { name: string; email: string; source: 'PRIMARY' | 'CONTACT'; contactId?: string };
export type PlannedDelivery = 'ISSUE_AND_EMAIL' | 'EMAIL' | 'PRINT' | 'SKIP';
export type DeliveryPreviewItem = {
  invoiceId: string;
  number: number;
  client: { id: string; name: string };
  statusBefore: string;
  group: DeliveryGroup | null;
  totalCents: number;
  balanceCents: number;
  dueAt: string | null;
  outcome: PlannedDelivery;
  reason: string | null;
  startsReminders: boolean;
  /** `otherAddresses` added to one invoice's email. */
  recipients: DeliveryRecipient[];
  otherAddresses?: string[];
  excludedRecipients: { recipient: DeliveryRecipient; reason: string }[];
  labelAddress: string[] | null;
};
export type DeliveryPreview = {
  eligible: boolean;
  reasons: { code: string; message: string }[];
  previewToken: string | null;
  method: DeliveryMethod;
  attachPdf: boolean;
  labelFormat: LabelFormat | null;
  items: DeliveryPreviewItem[];
  summary: {
    issueAndEmail: number;
    email: number;
    remindersStarted: number;
    print: number;
    skip: number;
    labels: number;
    labelsMissing: number;
  };
  today: string;
  companyTimeZone: string;
  limits: { invoices: number };
  /** Files from the invoice's notes, when one invoice is emailed. */
  attachments?: { id: string; fileName: string; size: number }[];
};
/** `attachmentIds` are files from the invoice's notes, when one invoice is emailed. */
export type DeliveryInput =
  | {
      method: 'EMAIL';
      attachPdf: boolean;
      attachmentIds?: string[];
      message?: { subject: string; body: string };
      /** The invoice template for this run, variables and all. */ template?: { subject: string; body: string };
      recipients?: { leaveOut?: string[]; others?: string[] };
      invoiceIds: string[];
    }
  | { method: 'PRINT'; labelFormat: LabelFormat; invoiceIds: string[] };
export type DeliveryOutcome = 'ISSUED_AND_QUEUED' | 'QUEUED' | 'PRINTED' | 'SKIPPED';
export type DeliveryResult = {
  deliveryId: string;
  createdAt: string;
  method: DeliveryMethod;
  attachPdf: boolean;
  labelFormat: LabelFormat | null;
  items: {
    position: number;
    invoiceId: string;
    number: number;
    clientId: string;
    clientName: string;
    statusBefore: string;
    statusAfter: string;
    outcome: DeliveryOutcome;
    reason: string | null;
    outboxEventId: string | null;
    labelAddress: string[] | null;
    remindersStarted: boolean;
  }[];
  summary: { issuedAndQueued: number; queued: number; printed: number; skipped: number; labels: number };
  downloads: { invoices: string; labels: string | null } | null;
};
