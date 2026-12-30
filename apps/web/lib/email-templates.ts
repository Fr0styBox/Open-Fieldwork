// Templates for the new quote and new invoice emails, and the message a
// person may change for one send. Pure helpers; the API checks the variables (apps/api/src/communications).
/** Also the client emails Open Fieldwork sends on its own (receipts, approval thanks, statements, signed jobs, bookings), the request confirmation, and the checklist and chemical treatment record emails. */
export type EmailTemplateKind =
  | 'QUOTE'
  | 'INVOICE'
  | 'RECEIPT'
  | 'QUOTE_APPROVED'
  | 'STATEMENT'
  | 'SIGNED_DOCUMENT'
  | 'BOOKING_CONFIRMED'
  | 'REQUEST_RECEIVED'
  | 'CHECKLIST'
  | 'CHEMICAL_TREATMENT'
  | 'JOB_FOLLOW_UP';
export type EmailTemplate = {
  kind: EmailTemplateKind;
  subject: string;
  body: string;
  custom: boolean;
  updatedAt: string | null;
  defaults: { subject: string; body: string };
  tokens: string[];
};
export type EmailMessage = { subject: string; body: string };

export const templateTitles: Record<EmailTemplateKind, string> = {
  QUOTE: 'New quote email',
  INVOICE: 'New invoice email',
  RECEIPT: 'Payment receipt',
  QUOTE_APPROVED: 'Quote approval thank-you',
  STATEMENT: 'Account statement email',
  SIGNED_DOCUMENT: 'Signed job copy',
  BOOKING_CONFIRMED: 'Booking confirmation',
  REQUEST_RECEIVED: 'Request received',
  CHECKLIST: 'Checklist email',
  CHEMICAL_TREATMENT: 'Chemical treatment record',
  JOB_FOLLOW_UP: 'Job follow-up',
};
/** What follows each message and stays as it is (keeps the invoice payment section fixed in the same way). */
export const templateHints: Record<EmailTemplateKind, string> = {
  QUOTE: 'The quote number, total, deposit and portal line follow your message.',
  INVOICE: 'The invoice number, balance and payment line follow your message.',
  RECEIPT:
    'Sent when a payment is recorded. The payment record and the note that nothing was charged follow your message.',
  QUOTE_APPROVED:
    'Sent when the client approves in the portal. The approval date, total, deposit and next step follow your message.',
  STATEMENT: 'The closing balance and the reference note follow your message; the statement PDF is attached.',
  SIGNED_DOCUMENT: 'Sent with a copy when a client signs a job; the attachment line follows your message.',
  BOOKING_CONFIRMED:
    'Sent when an online booking is confirmed. Who will visit, the estimated total and how to change it follow your message.',
  REQUEST_RECEIVED:
    'Sent when a client submits a request through an online form or the client hub (bookings get the booking confirmation instead). The request and the date follow your message.',
  CHECKLIST: 'Fills the email when a saved checklist is sent; the sender can change it. The checklist PDF is attached.',
  CHEMICAL_TREATMENT:
    'Fills the email when a treatment record is sent; the sender can change it. The date, address, applicator, chemicals, application details and weather follow your message.',
  JOB_FOLLOW_UP:
    'Sent when a job is closed (if automatic follow-ups are on) or from the job page. When the survey is included, its question and answer link follow your message.',
};
/** How each variable is offered in "Insert variable". */
export const tokenLabels: Record<string, string> = {
  client_name: 'Client name',
  company_name: 'Company name',
  document_word: 'quote / estimate / invoice',
  document_title: 'Quote / Estimate / Invoice',
  document_number: 'Number',
  document_total: 'Total',
  balance: 'Balance',
  due_date: 'Due date',
  amount: 'Amount paid',
  payment_method: 'Payment method',
  payment_date: 'Payment date',
  statement_balance: 'Statement balance',
  appointment: 'What was booked, when and where',
  request_title: 'Request title',
  checklist_name: 'Checklist name',
  treatment_date: 'Treatment date',
  job_number: 'Job number',
  job_title: 'Job title',
};

/** Puts `{{token}}` where the caret is (or replaces the selection) and returns the new text and caret. */
export function insertToken(text: string, start: number, end: number, token: string) {
  const inserted = `{{${token}}}`;
  return { text: text.slice(0, start) + inserted + text.slice(end), caret: start + inserted.length };
}

/** The message to send with the email: only when the person changed the filled template (otherwise it is filled at send time). */
export function changedMessage(filled: EmailMessage | null, edited: EmailMessage) {
  if (!filled) return null;
  const same = filled.subject.trim() === edited.subject.trim() && filled.body.trim() === edited.body.trim();
  return same ? null : { subject: edited.subject.trim(), body: edited.body.trim() };
}

/** A quick check before sending, matching the API: a one-line subject of 1–200 characters and a message of 1–5000. */
export function messageProblem(message: EmailMessage) {
  if (!message.subject.trim()) return 'Write a subject.';
  if (/[\r\n]/.test(message.subject)) return 'The subject is one line.';
  if (message.subject.trim().length > 200) return 'The subject is at most 200 characters.';
  if (!message.body.trim()) return 'Write a message.';
  if (message.body.trim().length > 5000) return 'The message is at most 5,000 characters.';
  return null;
}

/**
 * What is wrong with a template edited for one batch delivery, before it is sent: the message checks, then variables
 * of its kind only (the API checks the same).
 */
export function templateProblem(template: EmailMessage, tokens: readonly string[]) {
  const basic = messageProblem(template);
  if (basic) return basic;
  const unknown: string[] = [];
  for (const text of [template.subject, template.body]) {
    const rest = text.replace(/\{\{([a-z_]+)\}\}/g, (_, token: string) => {
      if (!tokens.includes(token)) unknown.push(token);
      return '';
    });
    if (/[{}]/.test(rest)) return 'Write variables as {{name}}.';
  }
  return unknown.length ? `Unknown variable: {{${unknown[0]}}}.` : null;
}

/** The template to send with a batch delivery: only when it differs from the saved one. */
export function changedTemplate(saved: EmailMessage, edited: EmailMessage) {
  const same = saved.subject.trim() === edited.subject.trim() && saved.body.trim() === edited.body.trim();
  return same ? null : { subject: edited.subject.trim(), body: edited.body.trim() };
}
