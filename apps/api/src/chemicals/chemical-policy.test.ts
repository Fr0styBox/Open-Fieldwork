import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chemicalsText,
  csvHeader,
  mixtureInput,
  sortTreatments,
  trackingSettings,
  treatmentDay,
  treatmentEmailInput,
  treatmentInput,
  treatmentRecordLines,
  treatmentsCsv,
  type ExportTreatment,
} from './chemical-policy';
import { jobDeletionBlockers } from '../work/job-status';
import { propertyDeletionBlockers } from '../crm/property-deletion';

// The contract is docs/features/chemical-tracking.md.
const base = { clientId: 'client', appliedOn: '2026-10-16', items: [{ chemicalId: 'chem' }] };

test('a treatment needs a real date, times in order, at least one chemical and bounded text', () => {
  assert.equal(treatmentInput.safeParse(base).success, true);
  for (const bad of [
    { appliedOn: '2026-02-30' },
    { startTime: '9:00' },
    { startTime: '24:00' },
    { startTime: '10:00', endTime: '09:59' },
    { items: [] },
    { items: [{ chemicalId: 'chem', concentration: 'x'.repeat(61) }] },
    { extra: true },
  ])
    assert.equal(treatmentInput.safeParse({ ...base, ...bad }).success, false, JSON.stringify(bad));
  assert.equal(
    treatmentInput.safeParse({ ...base, startTime: '09:00', endTime: '09:00' }).success,
    true,
    'a start and end in the same minute',
  );
  const parsed = treatmentInput.parse({ ...base, targetedPest: '  Aphids  ', notes: '   ', windDirection: null });
  assert.deepEqual(
    [parsed.targetedPest, parsed.notes, parsed.windDirection, parsed.startTime],
    ['Aphids', null, null, null],
    'text is trimmed and empty text is none',
  );
  assert.equal(treatmentInput.safeParse({ ...base, targetedPest: 'x'.repeat(121) }).success, false);
  assert.equal(treatmentInput.safeParse({ ...base, notes: 'x'.repeat(5000) }).success, true);
});

test('settings change only what they name, and mixtures list each chemical once', () => {
  assert.deepEqual(trackingSettings.parse({ enabled: true }), { enabled: true });
  assert.deepEqual(trackingSettings.parse({ companyLicenseNo: '  PCO-1 ' }), { companyLicenseNo: 'PCO-1' });
  assert.deepEqual(
    trackingSettings.parse({ applicators: [{ userId: 'u', licenseNo: '' }] }),
    { applicators: [{ userId: 'u', licenseNo: null }] },
    'an empty license clears it',
  );
  assert.equal(trackingSettings.safeParse({}).success, false);
  assert.equal(
    mixtureInput.safeParse({ name: 'Spring mix', items: [{ chemicalId: 'a' }, { chemicalId: 'a' }] }).success,
    false,
  );
  assert.equal(
    mixtureInput.safeParse({
      name: 'Spring mix',
      items: [{ chemicalId: 'a', concentration: '2%' }, { chemicalId: 'b' }],
    }).success,
    true,
  );
});

const row = (
  id: string,
  appliedOn: string,
  client: string,
  applicator: string | null,
  extra: Partial<ExportTreatment> = {},
): ExportTreatment => ({
  id,
  appliedOn,
  startTime: null,
  endTime: null,
  createdAt: new Date(`${appliedOn}T10:00:00Z`),
  client: { name: client },
  applicator: applicator ? { name: applicator } : null,
  property: null,
  job: null,
  applicatorLicenseNo: null,
  companyLicenseNo: null,
  items: [],
  targetedPest: null,
  totalApplied: null,
  units: null,
  applicationArea: null,
  applicationRate: null,
  windDirection: null,
  windVelocity: null,
  temperature: null,
  apparatusInfo: null,
  notes: null,
  recordedBy: 'Office',
  ...extra,
});

test('the list sorts by date (newest first), client or applicator (unset last), newest first within each', () => {
  const rows = [
    row('a', '2026-10-01', 'beta Gardens', 'Ravi'),
    row('b', '2026-10-03', 'Alder Works', null),
    row('c', '2026-10-02', 'Alder Works', 'asha'),
    row('d', '2026-10-02', 'Cedar', 'Ravi', { startTime: '14:00' }),
  ];
  assert.deepEqual(
    sortTreatments(rows, 'date').map((r) => r.id),
    ['b', 'd', 'c', 'a'],
    'same day: the later start first',
  );
  assert.deepEqual(
    sortTreatments(rows, 'client').map((r) => r.id),
    ['b', 'c', 'a', 'd'],
    'names ignore case',
  );
  assert.deepEqual(
    sortTreatments(rows, 'applicator').map((r) => r.id),
    ['c', 'd', 'a', 'b'],
  );
});

test('the CSV has one row per treatment with its chemicals, and neutralises spreadsheet formulas', () => {
  const items = [
    { name: 'Glyphosate 41%', registrationNo: 'REG-100', concentration: '2%' },
    { name: 'Neem oil', registrationNo: null, concentration: null },
  ];
  assert.equal(chemicalsText(items), 'Glyphosate 41% (REG-100) 2%; Neem oil');
  const csv = treatmentsCsv([
    row('a', '2026-10-16', '=HYPERLINK("x")', 'Asha', {
      startTime: '09:00',
      endTime: '09:45',
      items,
      property: { name: 'Home', address: '1 Synthetic Way' },
      job: { number: 7, title: 'Lawn' },
      notes: 'Line one\nline "two"',
    }),
  ]);
  const lines = csv.split('\r\n');
  assert.equal(
    lines[0],
    `\uFEFF${csvHeader.map((cell) => `"${cell}"`).join(',')}`,
    'a byte-order mark, then the header',
  );
  assert.match(
    lines[1],
    /^"2026-10-16","09:00","09:45","'=HYPERLINK\(""x""\)","Home, 1 Synthetic Way","#7 Lawn","Asha","","","Glyphosate 41% \(REG-100\) 2%; Neem oil",/,
  );
  assert.ok(csv.includes('"Line one\nline ""two"""'), 'notes keep their line break, quotes doubled');
  assert.ok(csv.endsWith('\r\n'));
});

test('treatment records block deleting their job or service address', () => {
  assert.deepEqual(
    jobDeletionBlockers({
      invoices: 0,
      timeEntries: 0,
      expenses: 0,
      startedVisits: 0,
      reminders: 0,
      confirmations: 0,
      attachments: 0,
      checklists: 0,
      chemicalTreatments: 2,
    }),
    ['2 chemical treatment records'],
  );
  assert.deepEqual(propertyDeletionBlockers({ requests: 0, quotes: 0, jobs: 0, invoices: 0, chemicalTreatments: 1 }), [
    '1 chemical treatment record',
  ]);
  assert.deepEqual(propertyDeletionBlockers({ requests: 0, quotes: 0, jobs: 0, invoices: 0 }), []);
});

test("The email lists the record in the form's order and leaves out empty fields", () => {
  const record = {
    appliedOn: '2026-10-18',
    startTime: '09:00',
    endTime: '09:45',
    applicatorLicenseNo: 'APP-7',
    companyLicenseNo: 'CO-1',
    targetedPest: 'Aphids',
    totalApplied: '2',
    units: 'litres',
    applicationArea: null,
    applicationRate: '1 l per 100 m²',
    windDirection: 'NE',
    windVelocity: null,
    temperature: '24 °C',
    apparatusInfo: null,
    notes: 'Kept off the vegetable bed.',
    client: { name: 'Mira Shah' },
    property: { name: 'Home', address: '7 Synthetic Road' },
    job: { number: 12, title: 'Spring spray' },
    applicator: { name: 'Ravi' },
    items: [
      { name: 'Neem oil', registrationNo: 'REG-9', concentration: '0.5%' },
      { name: 'Soap', registrationNo: null, concentration: null },
    ],
  };
  assert.deepEqual(treatmentRecordLines(record), [
    'Chemical treatment record',
    'Date: 18 October 2026, 09:00–09:45',
    'Client: Mira Shah',
    'Service address: Home, 7 Synthetic Road',
    'Job: #12 Spring spray',
    'Applicator: Ravi (license APP-7)',
    'Company license: CO-1',
    'Targeted pest: Aphids',
    'Total applied: 2 litres',
    'Application rate: 1 l per 100 m²',
    'Wind direction: NE',
    'Temperature: 24 °C',
    'Notes: Kept off the vegetable bed.',
    'Chemicals:',
    '- Neem oil (registration REG-9) 0.5%',
    '- Soap',
  ]);
  assert.equal(treatmentDay('2026-01-05'), '5 January 2026');
  assert.equal(treatmentEmailInput.safeParse({ recipient: 'client@example.invalid' }).success, true);
  for (const bad of [
    { recipient: 'nope' },
    { recipient: 'client@example.invalid', message: { subject: 'Two\nlines', body: 'x' } },
    { recipient: 'client@example.invalid', cc: 'x@example.invalid' },
  ])
    assert.equal(treatmentEmailInput.safeParse(bad).success, false, JSON.stringify(bad));
});
