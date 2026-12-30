// The company's subject and message for the new quote
// and new invoice emails, with variables, and the message a person may change for one send. Pure rules.
import { z } from 'zod';

/**
 * New quote and new invoice emails (sent by a person, who may change the message) and the client emails Open
 * Fieldwork sends itself: payment receipts, quote approval thanks, statements, signed jobs and booking confirmations;
 * the confirmation a client gets when their request arrives (automatic, email only); the checklist email and the
 * chemical treatment record (Jobs, email only, both sent by a person who may change the message); and the job
 * follow-up.
 */
export const emailTemplateKinds = [
  'QUOTE',
  'INVOICE',
  'RECEIPT',
  'QUOTE_APPROVED',
  'STATEMENT',
  'SIGNED_DOCUMENT',
  'BOOKING_CONFIRMED',
  'REQUEST_RECEIVED',
  'CHECKLIST',
  'CHEMICAL_TREATMENT',
  'JOB_FOLLOW_UP',
] as const;
export type EmailTemplateKind = (typeof emailTemplateKinds)[number];

/**
 * Variables per kind, in one token style (the follow-up templates use the same names). `document_word` is
 * "quote", "estimate" (when the company calls quotes estimates) or "invoice"; `document_title` capitalises it.
 */
export const emailTokens = {
  QUOTE: ['client_name', 'company_name', 'document_word', 'document_title', 'document_number', 'document_total'],
  INVOICE: [
    'client_name',
    'company_name',
    'document_word',
    'document_title',
    'document_number',
    'document_total',
    'balance',
    'due_date',
  ],
  RECEIPT: ['client_name', 'company_name', 'amount', 'payment_method', 'payment_date'],
  QUOTE_APPROVED: [
    'client_name',
    'company_name',
    'document_word',
    'document_title',
    'document_number',
    'document_total',
  ],
  STATEMENT: ['client_name', 'company_name', 'statement_balance'],
  SIGNED_DOCUMENT: ['client_name', 'company_name', 'document_number'],
  // `appointment`: what was booked, when and where ("Lawn mowing for Mon 20 Oct at 09:00 (Asia/Kolkata) at 8 Park Road").
  BOOKING_CONFIRMED: ['client_name', 'company_name', 'appointment'],
  // `request_title`: the online form's title, or what the client called it in the client hub.
  REQUEST_RECEIVED: ['client_name', 'company_name', 'request_title'],
  // `checklist_name`: the form's name; `treatment_date`: the day it was applied ("18 October 2026").
  CHECKLIST: ['client_name', 'company_name', 'checklist_name'],
  CHEMICAL_TREATMENT: ['client_name', 'company_name', 'treatment_date'],
  JOB_FOLLOW_UP: ['client_name', 'company_name', 'job_number', 'job_title'],
} as const satisfies Record<EmailTemplateKind, readonly string[]>;
export type EmailToken = (typeof emailTokens)[EmailTemplateKind][number];

/** The built-in templates, used until an administrator saves one. */
export const defaultEmailTemplates: Record<EmailTemplateKind, { subject: string; body: string }> = {
  QUOTE: {
    subject: '{{document_title}} #{{document_number}} from {{company_name}}',
    body: 'Hi {{client_name}},\n\nHere is your {{document_word}} from {{company_name}}.',
  },
  INVOICE: {
    subject: '{{document_title}} #{{document_number}} from {{company_name}}',
    body: 'Hi {{client_name}},\n\nHere is your invoice from {{company_name}} for {{balance}}.',
  },
  // The defaults keep the opening sentences these emails already had, so nothing changes until a company edits them.
  RECEIPT: {
    subject: 'Payment of {{amount}} received by {{company_name}}',
    body: 'Hi {{client_name}},\n\nThank you for your payment of {{amount}}.',
  },
  QUOTE_APPROVED: {
    subject: '{{document_title}} #{{document_number}} approved: thank you',
    body: 'Thank you for approving {{document_word}} #{{document_number}} from {{company_name}}.',
  },
  STATEMENT: {
    subject: 'Account statement from {{company_name}}',
    body: 'Hi {{client_name}},\n\nYour account statement from {{company_name}} is attached.',
  },
  SIGNED_DOCUMENT: {
    subject: 'Your signed job #{{document_number}} from {{company_name}}',
    body: 'Thank you for signing job #{{document_number}} with {{company_name}}.',
  },
  BOOKING_CONFIRMED: {
    subject: 'Your appointment with {{company_name}} is booked',
    body: 'Hi {{client_name}},\n\n{{company_name}} has booked {{appointment}}.',
  },
  // The checklist email keeps the subject and message it had (the form's name; "Your saved checklist is attached.").
  CHECKLIST: { subject: '{{checklist_name}}', body: 'Your saved checklist is attached.' },
  // The record itself follows the message.
  CHEMICAL_TREATMENT: {
    subject: 'Chemical treatment record from {{company_name}}',
    body: 'Hi {{client_name}},\n\nHere is the record of the chemical treatment on {{treatment_date}}.',
  },
  // The survey question and its answer page follow when the follow-up asks it.
  JOB_FOLLOW_UP: {
    subject: 'Thank you from {{company_name}}',
    body: 'Hi {{client_name}},\n\nThank you for choosing {{company_name}} for job #{{job_number}}. We would love to hear how it went.',
  },
  REQUEST_RECEIVED: {
    subject: '{{company_name}} received your request',
    body: 'Hi {{client_name}},\n\nThank you for your request. {{company_name}} has received it and will be in touch soon.',
  },
};

const oneLine = (value: string) => !/[\r\n]/.test(value);
/** A template's text: known variables of its kind only; a stray brace is refused, as in the follow-up templates. */
const templateText = (kind: EmailTemplateKind, max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .superRefine((value, ctx) => {
      const allowed = emailTokens[kind] as readonly string[];
      const rest = value.replace(/\{\{([a-z_]+)\}\}/g, (_, token: string) => {
        if (!allowed.includes(token)) ctx.addIssue({ code: 'custom', message: `Unknown variable: {{${token}}}` });
        return '';
      });
      if (/[{}]/.test(rest)) ctx.addIssue({ code: 'custom', message: 'Write variables as {{name}}' });
    });
export const emailTemplateInput = (kind: EmailTemplateKind) =>
  z
    .object({
      subject: templateText(kind, 200).refine(oneLine, 'The subject is one line'),
      body: templateText(kind, 5000),
    })
    .strict();

/** The message of one send, as the person left it: plain text, no variables (they were filled in the preview). */
export const emailMessageInput = z
  .object({
    subject: z.string().trim().min(1).max(200).refine(oneLine, 'The subject is one line'),
    body: z.string().trim().min(1).max(5000),
  })
  .strict();
export type EmailMessage = z.infer<typeof emailMessageInput>;

/** Fills the variables; a variable without a value becomes empty. */
export function renderEmailTemplate(
  template: { subject: string; body: string },
  values: Partial<Record<EmailToken, string>>,
) {
  const fill = (text: string) => text.replace(/\{\{([a-z_]+)\}\}/g, (_, token: EmailToken) => values[token] ?? '');
  return { subject: fill(template.subject).replace(/\s+/g, ' ').trim(), body: fill(template.body).trim() };
}

/** Values shown in Settings before a real quote or invoice is chosen. */
export function sampleValues(
  kind: EmailTemplateKind,
  companyName: string,
  money: (cents: number) => string,
  quoteWord: 'quote' | 'estimate',
): Record<EmailToken, string> {
  const word = kind === 'QUOTE' || kind === 'QUOTE_APPROVED' ? quoteWord : 'invoice';
  return {
    client_name: 'Alex Morgan',
    company_name: companyName,
    document_word: word,
    document_title: word.charAt(0).toUpperCase() + word.slice(1),
    document_number: '123',
    document_total: money(125000),
    balance: money(125000),
    due_date: 'Nov 1, 2026',
    amount: money(40000),
    payment_method: 'Cash',
    payment_date: 'Oct 18, 2026',
    statement_balance: money(85000),
    appointment: 'Lawn mowing for Mon 2 Nov at 09:00 at 12 Garden Road',
    request_title: 'Spring clean-up',
    checklist_name: 'Spring site checklist',
    treatment_date: '18 October 2026',
    job_number: '42',
    job_title: 'Spring clean-up',
  };
}
