import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultReminderRules,
  dueForRule,
  eligibleReminderRecipients,
  daysSince,
  invoiceTokens,
  newestDueOccurrence,
  quoteTokens,
  reminderRulesInput,
  renderReminder,
  resolveReminderLocalTime,
  type InvoiceRule,
  type QuoteRule,
  type Recipient,
  type ReminderClient,
  type TemplateToken,
} from './reminder-policy';

const quoteRule = (daysAfter = 1): QuoteRule => ({
  slot: 1,
  enabled: true,
  daysAfter,
  subject: 'Quote {{document_number}}',
  body: 'Hello {{client_name}}',
});
const invoiceRule = (daysAfter = 0, localTime = '08:00'): InvoiceRule => ({ ...quoteRule(daysAfter), localTime });
const values: Record<TemplateToken, string> = {
  company_name: 'Example Company',
  client_name: 'Synthetic Client',
  document_number: '42',
  document_total: 'INR 100.00',
  balance: 'INR 75.00',
  due_date: '2026-10-15',
  // Variables: added follow-up variables.
  client_first_name: 'Synthetic',
  document_title: 'Hedge refresh',
  company_phone: '+91 90000 00000',
  current_date: '2026-10-19',
  days_since_sent: '4',
  days_overdue: '4',
  sent_date: '2026-10-12',
};
const client = (): ReminderClient => ({
  name: 'Synthetic Client',
  email: 'primary@example.invalid',
  quoteFollowupsEnabled: true,
  invoiceRemindersEnabled: true,
  contacts: [
    {
      id: 'general',
      name: 'General billing',
      email: 'general@example.invalid',
      active: true,
      isBillingContact: true,
      properties: [],
      quoteFollowupsEnabled: true,
      invoiceRemindersEnabled: true,
    },
    {
      id: 'site',
      name: 'Site billing',
      email: 'site@example.invalid',
      active: true,
      isBillingContact: true,
      properties: [{ propertyId: 'property-a' }],
      quoteFollowupsEnabled: true,
      invoiceRemindersEnabled: true,
    },
  ],
});
const originals = (): Recipient[] => [
  { source: 'PRIMARY', name: 'Original primary', email: 'primary@example.invalid' },
  { source: 'CONTACT', contactId: 'general', name: 'Original general', email: 'general@example.invalid' },
  { source: 'CONTACT', contactId: 'site', name: 'Original site', email: 'site@example.invalid' },
];

test('reminder rules enforce original slot, offset and local-clock boundaries', () => {
  const valid = defaultReminderRules();
  valid.quoteRules[0] = quoteRule(0);
  valid.quoteRules[1] = { ...quoteRule(90), slot: 2 };
  valid.invoiceRules[0] = invoiceRule(0, '00:00'); // Due-day and editable time controls.
  valid.invoiceRules[1] = { ...invoiceRule(90, '23:59'), slot: 2 };
  assert.equal(reminderRulesInput.safeParse(valid).success, true);
  for (const daysAfter of [-1, 91, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const candidate = structuredClone(valid);
    candidate.quoteRules[0]!.daysAfter = daysAfter;
    assert.equal(reminderRulesInput.safeParse(candidate).success, false, `offset ${daysAfter}`);
  }
  for (const localTime of ['8:00', '24:00', '12:60', '08:00:01', '08:00Z']) {
    const candidate = structuredClone(valid);
    candidate.invoiceRules[0]!.localTime = localTime;
    assert.equal(reminderRulesInput.safeParse(candidate).success, false, localTime);
  }
  const duplicate = structuredClone(valid);
  duplicate.quoteRules[1]!.daysAfter = 0;
  assert.equal(reminderRulesInput.safeParse(duplicate).success, false);
  duplicate.quoteRules[1]!.enabled = false;
  assert.equal(reminderRulesInput.safeParse(duplicate).success, true);
  duplicate.quoteRules[1]!.slot = 1;
  assert.equal(reminderRulesInput.safeParse(duplicate).success, false);
  assert.equal(reminderRulesInput.safeParse({ ...valid, quoteRules: [valid.quoteRules[0]] }).success, false);
  assert.equal(reminderRulesInput.safeParse({ ...valid, companyId: 'foreign' }).success, false);
});

test('reminder templates reject unknown and malformed interpolation and header injection', () => {
  for (const subject of [
    '{{unknown}}',
    '{{CLIENT_NAME}}',
    '{{ client_name }}',
    '{{client_name}',
    '{{{client_name}}}',
    '{{client.name}}',
    '{{constructor}}',
    '{{__proto__}}',
    'Hello\r\nBcc: outsider@example.invalid',
  ]) {
    assert.throws(() => renderReminder({ subject, body: 'Hello' }, values, 'INVOICE'), subject);
  }
  assert.throws(() => renderReminder({ subject: 'Reminder', body: '{{process_env}}' }, values, 'INVOICE'));
  // Each kind accepts its own variables (days since sending for quotes; days overdue and the sent date for invoices).
  for (const kind of ['QUOTE', 'INVOICE'] as const) {
    const tokens = kind === 'QUOTE' ? quoteTokens : invoiceTokens;
    const all = tokens.map((key) => `{{${key}}}`).join(' / ');
    assert.equal(
      renderReminder({ subject: 'Reminder', body: all }, values, kind).body,
      tokens.map((key) => values[key]).join(' / '),
    );
  }
  assert.throws(
    () => renderReminder({ subject: 'Reminder', body: '{{days_overdue}}' }, values, 'QUOTE'),
    /days_overdue is not available for quote follow-ups/,
  );
  assert.throws(
    () => renderReminder({ subject: 'Reminder', body: '{{days_since_sent}}' }, values, 'INVOICE'),
    /days_since_sent is not available for invoice reminders/,
  );
  assert.equal(
    reminderRulesInput.safeParse({
      quoteRules: [quoteRule(1), { ...quoteRule(3), slot: 2, body: 'Sent {{sent_date}}' }],
      invoiceRules: [invoiceRule(0), { ...invoiceRule(3), slot: 2 }],
    }).success,
    false,
    'a quote rule cannot use an invoice-only variable',
  );
});

test('reminder substitution stays literal, bounds rendered output and sanitizes subject values', () => {
  const synthetic = { ...values, client_name: 'A\r\nB', company_name: '$& {{balance}} <literal>' };
  const result = renderReminder(
    { subject: 'For {{client_name}}', body: '{{company_name}}\nDue {{balance}}' },
    synthetic,
    'INVOICE',
  );
  assert.equal(result.subject, 'For A  B');
  assert.equal(result.body, '$& {{balance}} <literal>\nDue INR 75.00');
  assert.throws(() =>
    renderReminder({ subject: '{{client_name}}', body: 'ok' }, { ...values, client_name: 'x'.repeat(1001) }, 'INVOICE'),
  );
  assert.throws(() =>
    renderReminder(
      { subject: 'ok', body: '{{client_name}}' },
      { ...values, client_name: 'x'.repeat(20001) },
      'INVOICE',
    ),
  );
  assert.throws(() => renderReminder({ subject: 'x'.repeat(201), body: 'ok' }, values, 'INVOICE'));
  assert.throws(() => renderReminder({ subject: 'ok', body: 'x'.repeat(5001) }, values, 'INVOICE'));
});

test('reminder DST policy chooses the first valid gap minute and earlier repeated time', () => {
  assert.equal(
    resolveReminderLocalTime('2026-03-08', '02:30', 'America/New_York').toISOString(),
    '2026-03-08T07:00:00.000Z',
  );
  assert.equal(
    resolveReminderLocalTime('2026-11-01', '01:30', 'America/New_York').toISOString(),
    '2026-11-01T05:30:00.000Z',
  );
  assert.equal(
    resolveReminderLocalTime('2026-03-08', '03:00', 'America/New_York').toISOString(),
    '2026-03-08T07:00:00.000Z',
  );
});

test('reminder clock resolution handles non-hour changes and quarter-hour company offsets', () => {
  assert.equal(
    resolveReminderLocalTime('2026-10-04', '02:15', 'Australia/Lord_Howe').toISOString(),
    '2026-10-03T15:30:00.000Z',
  );
  assert.equal(
    resolveReminderLocalTime('2026-04-05', '01:45', 'Australia/Lord_Howe').toISOString(),
    '2026-04-04T14:45:00.000Z',
  );
  assert.equal(
    resolveReminderLocalTime('2026-10-15', '08:00', 'Asia/Kathmandu').toISOString(),
    '2026-10-15T02:15:00.000Z',
  );
  assert.throws(() => resolveReminderLocalTime('2026-10-15', '24:00', 'UTC'));
  assert.throws(() => resolveReminderLocalTime('2026-10-15', '08:00', 'Unknown/Zone'));
});

test('a skipped company calendar date advances to its first valid future local minute', () => {
  assert.equal(
    resolveReminderLocalTime('2011-12-30', '12:00', 'Pacific/Apia').toISOString(),
    '2011-12-30T10:00:00.000Z',
  );
  const skippedDay = dueForRule({
    kind: 'QUOTE',
    anchorAt: new Date('2011-12-29T22:00:00Z'),
    dueAt: null,
    timeZone: 'Pacific/Apia',
    rule: quoteRule(1),
  });
  assert.equal(skippedDay?.dueAt.toISOString(), '2011-12-30T10:00:00.000Z');
  assert.equal(skippedDay?.dueLocal, '2011-12-31 00:00');
});

test('quote calendar-day offsets retain local minutes across 23 and 25 hour days', () => {
  const spring = dueForRule({
    kind: 'QUOTE',
    anchorAt: new Date('2026-03-07T16:22:59.123Z'),
    dueAt: null,
    timeZone: 'America/New_York',
    rule: quoteRule(),
  });
  assert.equal(spring?.dueAt.toISOString(), '2026-03-08T15:22:00.000Z');
  assert.equal(spring?.dueLocal, '2026-03-08 11:22');
  const autumn = dueForRule({
    kind: 'QUOTE',
    anchorAt: new Date('2026-10-31T15:22:59.123Z'),
    dueAt: null,
    timeZone: 'America/New_York',
    rule: quoteRule(),
  });
  assert.equal(autumn?.dueAt.toISOString(), '2026-11-01T16:22:00.000Z');
  assert.equal(autumn?.dueLocal, '2026-11-01 11:22');
  const zero = dueForRule({
    kind: 'QUOTE',
    anchorAt: new Date('2026-10-15T04:00:59.999Z'),
    dueAt: null,
    timeZone: 'Asia/Kolkata',
    rule: quoteRule(0),
  });
  assert.equal(zero?.dueAt.toISOString(), '2026-10-15T04:00:00.000Z');
});

test('reminder dates cross leap days and years without fixed-month shortcuts', () => {
  const check = (anchor: string, days: number, expected: string) => {
    const result = dueForRule({
      kind: 'QUOTE',
      anchorAt: new Date(anchor),
      dueAt: null,
      timeZone: 'UTC',
      rule: quoteRule(days),
    });
    assert.equal(result?.dueAt.toISOString(), expected);
  };
  check('2028-02-28T08:10Z', 1, '2028-02-29T08:10:00.000Z');
  check('2026-12-31T23:55Z', 1, '2027-01-01T23:55:00.000Z');
  check('2026-01-01T08:10Z', 90, '2026-04-01T08:10:00.000Z');
});

test('invoice reminder uses company due date and configured clock independent of send anchor', () => {
  const input = {
    kind: 'INVOICE' as const,
    anchorAt: new Date('2026-01-01T17:45Z'),
    dueAt: new Date('2026-10-15T00:00Z'),
    timeZone: 'America/Los_Angeles',
    rule: invoiceRule(0, '09:17'),
  };
  const due = dueForRule(input);
  assert.equal(due?.dueAt.toISOString(), '2026-10-14T16:17:00.000Z');
  assert.equal(due?.dueLocal, '2026-10-14 09:17');
  assert.equal(
    dueForRule({ ...input, anchorAt: new Date('2026-10-01T00:00Z') })?.dueAt.toISOString(),
    due?.dueAt.toISOString(),
  );
  assert.equal(dueForRule({ ...input, dueAt: null }), null);
});

test('newest overdue selection is inclusive, deterministic and leaves inputs unchanged', () => {
  const now = new Date('2026-10-15T08:00:00.000Z');
  const rows = [
    { id: 'future', slot: 2, dueAt: new Date(+now + 1) },
    { id: 'old', slot: 1, dueAt: new Date(+now - 86400000) },
    { id: 'z', slot: 2, dueAt: new Date(now) },
    { id: 'slot-one', slot: 1, dueAt: new Date(now) },
    { id: 'a', slot: 2, dueAt: new Date(now) },
  ];
  const saved = structuredClone(rows);
  assert.deepEqual(newestDueOccurrence(rows, now), { selectedId: 'a', skippedIds: ['z', 'slot-one', 'old'] });
  assert.deepEqual(rows, saved);
  assert.deepEqual(newestDueOccurrence([rows[0]!], now), { selectedId: null, skippedIds: [] });
  assert.deepEqual(newestDueOccurrence([], now), { selectedId: null, skippedIds: [] });
});

test('follow-up preferences are per identity and kind rather than current billing list alone', () => {
  const current = client();
  current.quoteFollowupsEnabled = false;
  current.contacts[0]!.invoiceRemindersEnabled = false;
  assert.deepEqual(
    eligibleReminderRecipients(originals(), current, 'QUOTE', 'property-a').map((x) => x.contactId),
    ['general', 'site'],
  );
  assert.deepEqual(
    eligibleReminderRecipients(originals(), current, 'INVOICE', 'property-a').map((x) => x.contactId),
    [undefined, 'site'],
  );
  assert.deepEqual(eligibleReminderRecipients([], current, 'QUOTE', 'property-a'), []);
});

test('recipient intersection excludes new, reassigned, changed and unauthorized contacts', () => {
  const snapshots = originals();
  const current = client();
  current.email = 'replacement@example.invalid';
  current.contacts[0]!.id = 'replacement-id';
  current.contacts.push({ ...current.contacts[0]!, id: 'new-contact', email: 'new@example.invalid' });
  assert.deepEqual(
    eligibleReminderRecipients(snapshots, current, 'INVOICE', 'property-a').map((x) => x.contactId),
    ['site'],
  );
  for (const change of [
    (c: ReminderClient) => {
      c.contacts[1]!.active = false;
    },
    (c: ReminderClient) => {
      c.contacts[1]!.isBillingContact = false;
    },
    (c: ReminderClient) => {
      c.contacts[1]!.email = 'changed@example.invalid';
    },
    (c: ReminderClient) => {
      c.contacts[1]!.properties = [{ propertyId: 'property-b' }];
    },
  ]) {
    const modified = client();
    change(modified);
    assert.equal(
      eligibleReminderRecipients(snapshots, modified, 'QUOTE', 'property-a').some((x) => x.contactId === 'site'),
      false,
    );
  }
  assert.deepEqual(
    eligibleReminderRecipients(snapshots, client(), 'QUOTE', null).map((x) => x.contactId),
    [undefined, 'general'],
  );
  assert.deepEqual(snapshots, originals());
});

test('recipient deduplication follows eligible original identities and case-folded addresses', () => {
  const current = client();
  const original = originals();
  original.push({ ...original[0]!, email: 'PRIMARY@EXAMPLE.INVALID' });
  assert.deepEqual(eligibleReminderRecipients(original, current, 'QUOTE', 'property-a'), originals());
  current.email = 'GENERAL@EXAMPLE.INVALID';
  current.quoteFollowupsEnabled = false;
  const originalGeneral = [originals()[1]!];
  assert.deepEqual(
    eligibleReminderRecipients(originalGeneral, current, 'QUOTE', 'property-a'),
    originalGeneral,
    'A newly matching primary address must not mask an eligible original contact identity',
  );
});

test('Whole local days since a date, never negative', () => {
  assert.deepEqual(
    [
      daysSince('2026-10-15', '2026-10-19'),
      daysSince('2026-10-19', '2026-10-19'),
      daysSince('2026-10-20', '2026-10-19'),
      daysSince('2026-12-31', '2027-01-02'),
      daysSince('2026-03-28', '2026-03-30'),
    ],
    [4, 0, 0, 2, 2],
  );
});
