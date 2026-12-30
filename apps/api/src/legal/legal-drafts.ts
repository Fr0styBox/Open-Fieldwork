import { LEGAL_TITLES, LegalKind } from './legal-policy';

/**
 * Editable starting points that describe what Open Fieldwork actually records and does. They name no legal entity,
 * contact detail, statutory period, certification or country-specific obligation: each of those is a [[placeholder]]
 * the business completes, and a version cannot be published while one is left. The first placeholder is a review note
 * to delete once the text has been checked. Plain text: "## " starts a heading, "- " a list item and a blank line a
 * new paragraph (docs/features/legal-documents.md "Text").
 */
const REVIEW_NOTE =
  '[[Review note: Open Fieldwork prepared this draft from the features your business uses in Open Fieldwork. It is not legal advice. Check it against how your business actually works and the laws that apply where you operate (ideally with a lawyer), complete every placeholder in double square brackets, then delete this note. The document cannot be published while any placeholder is left.]]';

const PRIVACY_POLICY = `${REVIEW_NOTE}

This Privacy Policy explains how [[Legal name of your business]] ("we", "us") collects, uses and protects personal information about our clients and the people who contact us, including when they use our client hub or our online request and booking forms.

## Who we are

[[Legal name of your business]], [[Business address]]. For questions about privacy, contact us at [[Contact email or phone number for privacy questions]].

## What we collect

- Contact details: names, email addresses, phone numbers and the contacts you ask us to send quotes and invoices to.
- The addresses of the properties where we work and the details you tell us about them.
- What you ask us for and what we do: requests, quotes, scheduled visits and jobs, checklists completed during the work, notes, and photos or files about the work.
- Signatures and typed names you give when you approve a quote or confirm finished work, with the time you gave them.
- Billing records: invoices, the payments we record, deposits, refunds and your account balance.
- The emails we send you and the requests and messages you send us through our forms or client hub.
- What you do in the client hub, such as approving a quote, requesting changes, confirming a visit or accepting these terms, and when you did it.
- [[Any other information your business collects, for example from phone calls, your website or marketing]]

## How we use it

- To answer requests, prepare quotes, schedule and carry out the work, and invoice and record payments.
- To send you quotes, invoices, receipts, appointment and payment reminders, and follow-up messages about our work.
- To keep accurate business and financial records.
- [[Whether you send marketing messages, and how people can stop them]]
- [[The legal grounds or purposes the laws that apply to you ask you to state]]

## Who can see it

Our team members see the information they need for their work; what each person can see depends on their role. We use service providers to run our business:

- Open Fieldwork, the field-service management software where we keep these records. [[Where your records are hosted, if you need to state it]]
- [[The service that delivers our emails]]
- [[Your payment provider, if clients can pay online. Card and bank details are entered on the provider's own payment page and are not stored in our records]]
- [[Any other service providers, for example accounting or mapping]]

[[State whether you sell or share personal information for advertising. If you never do, say so]]

## How long we keep it

We keep information for as long as our Data Retention and Deletion Policy says. [[Or summarise your retention periods here]]

## Your choices

To ask for a copy of the information we hold about you, to correct it or to ask us to delete it, contact us at [[Contact email or phone number for privacy questions]]. Some records, such as invoices and payments, may have to be kept for a period even after a deletion request. [[The rights people have under the laws that apply to you, how you respond and how to complain to a regulator, if any]]

## Security

Our records can only be opened by our team members with their own sign-in, and each person sees what their role allows. Client hub links are personal and stop working after a while or when a new link is sent; please do not share yours. [[Any other security measures you want to describe]]

## Changes to this policy

When we change this policy we publish a new version with the date it takes effect. Earlier versions stay available from this page.
`;

const CLIENT_HUB_TERMS = `${REVIEW_NOTE}

These terms apply when you use the client hub of [[Legal name of your business]] ("we", "us"), where you can see and respond to the work we do for you.

## Your client hub link

You open the client hub with a personal link that we email to you. The link stops working after a while or when a newer link is sent, and you can ask for a new one from our client hub sign-in page or by contacting us. Anyone who has your link can use your client hub until it stops working, so please keep it private and tell us if you think someone else has it.

## What you can do

- See your quotes, choose optional items, approve a quote or ask for changes.
- See your upcoming visits and confirm them.
- See your invoices and receipts and download them as PDF files.
- Send us a new request.
- [[Pay invoices and deposits online, if you offer it]]

## Approving quotes

When you approve a quote in the client hub, we record the version you approved, the name or signature you gave and the time. Your approval means you agree to the work and the price on that quote, including any deposit or payment schedule shown on it. [[Your terms for cancelling or changing approved work]]

## Payments

[[When invoices are due, the payment methods you accept and any charges for late payment]] [[If clients can pay online: the name of your payment provider. A payment is recorded once the provider confirms it]]

## Keeping your details correct

Please tell us when your contact details or property information change, so that quotes, invoices and reminders reach the right person.

## Availability

We aim to keep the client hub available, but it may sometimes be unavailable. You can always contact us directly at [[Contact email or phone number]].

## Your information

Our Privacy Policy explains how we handle your personal information.

## Changes to these terms

When we change these terms we publish a new version with the date it takes effect. If we ask you to accept a new version, the client hub asks you to accept it before you approve, confirm, pay or request anything there.

## Law and disputes

[[The law that governs these terms and where disputes are resolved]]
`;

const DATA_RETENTION_POLICY = `${REVIEW_NOTE}

This policy explains how long [[Legal name of your business]] ("we", "us") keeps the records we hold about clients and their work, and how records are deleted.

## How long we keep records

- Client and property records: [[Retention period, for example for as long as you are our client and a set time after our last work for you]]. When we stop working with a client we archive their record; an archived record stays available to our team.
- Requests, quotes, jobs, visits, checklists and notes: [[Retention period]].
- Invoices, payments, deposits, refunds and the history of their changes: [[The period your tax and accounting laws require]]. Once an invoice has been sent it stays in our records; a mistaken invoice is cancelled (voided) rather than deleted, so the financial history stays complete.
- Photos and files attached to records: [[Retention period]].
- Emails we send: a record of each message, its recipients and its text, [[Retention period]].
- Time records of our team, including the location captured when a timer starts and stops if location capture is used: [[Retention period]].
- The history of who changed what in our records, and when: [[Retention period]].
- Quote approvals, signatures and acceptances of our client hub terms: kept with the record they belong to, for [[Retention period]].

## What is removed automatically

- [[Ask whoever runs your Open Fieldwork whether the clean-up of unattached uploads is turned on. When it is, files that were uploaded but never attached to a record are removed after a set period, a week unless configured otherwise. Keep this item if it is on, otherwise delete it]]
- Client hub links stop working when they expire or when a newer link is sent.
- Nothing else is deleted automatically. Records are deleted only when an authorised team member deletes them, and records we must keep are not deleted.

## Deleting records

A client record can only be deleted while nothing has to be kept with it, such as requests, quotes, jobs, invoices, payments or signed approvals; otherwise it is archived instead. To ask us to delete your information, contact [[Contact email or phone number]]. [[How quickly you respond, and how you handle information you must keep, for example by deleting it when the required period ends]]

## Backups

[[Whether backups exist, how long they are kept and how deletions reach them]]

## Changes to this policy

When we change this policy we publish a new version with the date it takes effect. Earlier versions stay available from this page.
`;

const STARTERS: Record<LegalKind, string> = { PRIVACY_POLICY, CLIENT_HUB_TERMS, DATA_RETENTION_POLICY };
export function starterDraft(kind: LegalKind) {
  return { title: LEGAL_TITLES[kind], body: STARTERS[kind] };
}
