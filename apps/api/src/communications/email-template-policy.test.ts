import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultEmailTemplates,
  emailMessageInput,
  emailTemplateInput,
  emailTemplateKinds,
  emailTokens,
  renderEmailTemplate,
  sampleValues,
} from './email-template-policy';

test("Templates use only their kind's variables and keep the subject on one line", () => {
  for (const kind of emailTemplateKinds)
    assert.ok(emailTemplateInput(kind).safeParse(defaultEmailTemplates[kind]).success, `${kind} default is valid`);
  const quote = emailTemplateInput('QUOTE');
  assert.equal(
    quote.safeParse({ subject: 'Quote #{{document_number}}', body: 'Balance {{balance}}' }).success,
    false,
    'a quote has no balance',
  );
  assert.equal(quote.safeParse({ subject: 'Hi {{CLIENT_NAME}}', body: 'x' }).success, false, 'unknown spelling');
  assert.equal(quote.safeParse({ subject: 'Hi', body: 'Price {total}' }).success, false, 'a stray brace');
  assert.equal(quote.safeParse({ subject: 'Line one\nline two', body: 'x' }).success, false);
  assert.equal(quote.safeParse({ subject: ' ', body: 'x' }).success, false);
  assert.equal(
    emailTemplateInput('INVOICE').safeParse({ subject: 'Due {{due_date}}', body: 'You owe {{balance}}' }).success,
    true,
  );
  assert.equal(
    emailMessageInput.safeParse({ subject: 'Edited', body: 'Plain text with {{braces}} kept' }).success,
    true,
    'a sent message is literal text',
  );
  assert.equal(emailMessageInput.safeParse({ subject: 'Two\nlines', body: 'x' }).success, false);
  assert.equal(emailMessageInput.safeParse({ subject: 'x', body: 'x', extra: 1 }).success, false);
});

test('Rendering fills variables, empties missing ones and flattens the subject', () => {
  const money = (cents: number) => `₹${(cents / 100).toFixed(2)}`;
  const values = sampleValues('INVOICE', 'Greenway Services', money, 'quote');
  assert.deepEqual(renderEmailTemplate(defaultEmailTemplates.INVOICE, values), {
    subject: 'Invoice #123 from Greenway Services',
    body: 'Hi Alex Morgan,\n\nHere is your invoice from Greenway Services for ₹1250.00.',
  });
  assert.deepEqual(renderEmailTemplate(defaultEmailTemplates.QUOTE, sampleValues('QUOTE', 'Acme', money, 'estimate')), {
    subject: 'Estimate #123 from Acme',
    body: 'Hi Alex Morgan,\n\nHere is your estimate from Acme.',
  });
  assert.equal(
    renderEmailTemplate(
      { subject: 'Total {{document_total}}  for   you', body: '{{document_total}}' },
      { document_total: '' },
    ).subject,
    'Total for you',
  );
});

test('The automatic client emails keep their opening sentences and take their own variables', () => {
  const money = (cents: number) => `INR ${(cents / 100).toFixed(2)}`;
  const values = sampleValues('RECEIPT', 'Acme', money, 'quote');
  assert.deepEqual(renderEmailTemplate(defaultEmailTemplates.RECEIPT, values), {
    subject: 'Payment of INR 400.00 received by Acme',
    body: 'Hi Alex Morgan,\n\nThank you for your payment of INR 400.00.',
  });
  assert.equal(
    renderEmailTemplate(defaultEmailTemplates.QUOTE_APPROVED, sampleValues('QUOTE_APPROVED', 'Acme', money, 'estimate'))
      .body,
    'Thank you for approving estimate #123 from Acme.',
  );
  assert.equal(
    renderEmailTemplate(defaultEmailTemplates.BOOKING_CONFIRMED, {
      client_name: 'Arjun',
      company_name: 'Acme',
      appointment: 'Lawn mowing for Mon at 09:00 at 8 Park',
    }).body,
    'Hi Arjun,\n\nAcme has booked Lawn mowing for Mon at 09:00 at 8 Park.',
  );
  assert.equal(
    emailTemplateInput('STATEMENT').safeParse({ subject: 'Statement', body: 'Owing {{statement_balance}}' }).success,
    true,
  );
  assert.equal(
    emailTemplateInput('STATEMENT').safeParse({ subject: 'Statement', body: 'Owing {{balance}}' }).success,
    false,
    'statements name their closing balance',
  );
  assert.equal(
    emailTemplateInput('SIGNED_DOCUMENT').safeParse({ subject: 'Job {{document_number}}', body: '{{appointment}}' })
      .success,
    false,
  );
});

test('The request confirmation names the request and takes only its own variables', () => {
  assert.deepEqual(emailTokens.REQUEST_RECEIVED, ['client_name', 'company_name', 'request_title']);
  assert.deepEqual(
    renderEmailTemplate(defaultEmailTemplates.REQUEST_RECEIVED, {
      client_name: 'Mira Shah',
      company_name: 'Green Co',
      request_title: 'Hedge trim',
    }),
    {
      subject: 'Green Co received your request',
      body: 'Hi Mira Shah,\n\nThank you for your request. Green Co has received it and will be in touch soon.',
    },
  );
  assert.equal(
    emailTemplateInput('REQUEST_RECEIVED').safeParse({ subject: 'About {{request_title}}', body: 'Hi {{client_name}}' })
      .success,
    true,
  );
  assert.equal(
    emailTemplateInput('REQUEST_RECEIVED').safeParse({ subject: 'Total {{document_total}}', body: 'x' }).success,
    false,
    "another kind's variable",
  );
});
