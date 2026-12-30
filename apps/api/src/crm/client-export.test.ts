import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clientCsv,
  clientVcards,
  exportHeadings,
  foldLine,
  nameParts,
  vcardText,
  type ExportClient,
} from './client-export';

const client = (values: Partial<ExportClient> = {}): ExportClient => ({
  id: 'c1',
  name: 'Asha Rao',
  title: null,
  firstName: null,
  lastName: null,
  companyName: null,
  companyNamePrimary: false,
  email: 'asha@example.invalid',
  phone: '555 0100',
  phoneType: 'MAIN',
  emailType: 'MAIN',
  otherPhones: [],
  otherEmails: [],
  billingAddress: '1 Example Road\nChennai',
  notes: null,
  archived: false,
  createdAt: new Date('2026-10-17T20:00:00.000Z'),
  quoteFollowupsEnabled: true,
  invoiceRemindersEnabled: false,
  appointmentRemindersEnabled: true,
  jobFollowUpsEnabled: false,
  leadSource: { name: 'Referral' },
  tagLinks: [{ tag: { name: 'Weekly' } }, { tag: { name: 'Gold' } }],
  properties: [],
  ...values,
});

test("Export Client Information: one CSV row per property with the import's headings", () => {
  const fields = [
    { id: 'f1', name: 'Gate code', valueType: 'TEXT' },
    { id: 'f2', name: 'Has dog', valueType: 'BOOLEAN' },
  ];
  const values = new Map<string, unknown>([
    ['c1:f1', '4417'],
    ['c1:f2', true],
  ]);
  const twoHomes = client({
    properties: [
      { name: 'Home', address: '1 Example Road', city: 'Chennai', postalCode: '600001', accessNotes: null },
      { name: 'Shop', address: '22 Market St', city: null, postalCode: null, accessNotes: 'Back door' },
    ],
  });
  const { csv, rows } = clientCsv(
    [twoHomes, client({ id: 'c2', name: '=Bina', tagLinks: [], leadSource: null, archived: true })],
    fields,
    values,
    'Asia/Kolkata',
  );
  assert.equal(rows, 3);
  const lines = csv.replace(/^﻿/, '').split('\r\n');
  assert.equal(lines[0], [...exportHeadings, 'Gate code', 'Has dog'].map((heading) => `"${heading}"`).join(','));
  assert.equal(
    lines[1],
    '"Asha Rao","","","","","","asha@example.invalid","555 0100","","","","","","1 Example Road\nChennai","","Gold, Weekly","Referral","FALSE","TRUE","FALSE","TRUE","FALSE","2026-10-18","Home","1 Example Road","Chennai","600001","","4417","Yes"',
    "the created date is the company's day; tags are sorted",
  );
  assert.ok(lines[2].startsWith('"Asha Rao",') && lines[2].includes('"Shop","22 Market St","","","Back door"'));
  assert.equal(
    lines[3],
    `"'=Bina","","","","","","asha@example.invalid","555 0100","","","","","","1 Example Road\nChennai","","","","TRUE","TRUE","FALSE","TRUE","FALSE","2026-10-18","","","","","","",""`,
    'a formula is neutralised; no property leaves the property cells empty',
  );
});

test('vCard 3.0 text escaping, name parts and folding', () => {
  assert.equal(vcardText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.deepEqual(
    [nameParts('Asha Rao'), nameParts('Mary Ann Lee'), nameParts('Acme')],
    [
      { family: 'Rao', given: 'Asha' },
      { family: 'Lee', given: 'Mary Ann' },
      { family: 'Acme', given: '' },
    ],
  );
  const folded = foldLine(`NOTE:${'é'.repeat(60)}`).split('\r\n');
  assert.ok(
    folded.length > 1 &&
      folded.every((line) => Buffer.byteLength(line) <= 75) &&
      folded.slice(1).every((line) => line.startsWith(' ')),
  );
  assert.equal(
    folded.map((line, index) => (index ? line.slice(1) : line)).join(''),
    `NOTE:${'é'.repeat(60)}`,
    'no character is split',
  );
  const cards = clientVcards([
    client({
      notes: 'Gate, side',
      properties: [
        { name: 'Home', address: '1 Example Road', city: 'Chennai', postalCode: '600001', accessNotes: null },
      ],
    }),
  ]);
  assert.equal(
    cards,
    [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Asha Rao',
      'N:Rao;Asha;;;',
      'EMAIL;TYPE=INTERNET:asha@example.invalid',
      'TEL;TYPE=VOICE:555 0100',
      'ADR;TYPE=POSTAL:;;1 Example Road\\nChennai;;;;',
      'ADR:;;1 Example Road;Chennai;;600001;',
      'CATEGORIES:Gold,Weekly',
      'NOTE:Gate\\, side',
      'END:VCARD',
      '',
    ].join('\r\n'),
  );
  assert.equal(clientVcards([]), '');
});

test('Name parts export as their own columns and as the vCard name, title and organisation', () => {
  const parted = client({
    name: 'Asha Rao',
    title: 'MS',
    firstName: 'Asha',
    lastName: 'Rao',
    companyName: 'Alder; Works',
  });
  const commercial = client({
    id: 'c2',
    name: 'Alder Works',
    companyName: 'Alder Works',
    companyNamePrimary: true,
    email: null,
    phone: null,
    billingAddress: null,
    tagLinks: [],
    leadSource: null,
  });
  const lines = clientCsv([parted, commercial], [], new Map(), 'UTC').csv.replace(/^﻿/, '').split('\r\n');
  assert.ok(lines[1].startsWith('"Asha Rao","Ms.","Asha","Rao","Alder; Works","FALSE",'), lines[1]);
  assert.ok(lines[2].startsWith('"Alder Works","","","","Alder Works","TRUE",'), lines[2]);
  const [first, second] = clientVcards([parted, commercial]).split('END:VCARD');
  assert.ok(first.includes('N:Rao;Asha;;Ms.;\r\nORG:Alder\\; Works\r\n'), first);
  assert.ok(second.includes('FN:Alder Works\r\nN:;;;;\r\nORG:Alder Works\r\n'), second);
});

test('Every phone and email exports, by type in the CSV and typed in the vCard', () => {
  const typed = client({
    phoneType: 'MOBILE',
    otherPhones: [
      { number: '555 0101', type: 'MOBILE', receivesMessages: true },
      { number: '555 0102', type: 'FAX', receivesMessages: false },
      { number: '555 0103', type: 'MAIN', receivesMessages: false },
    ],
    emailType: 'PERSONAL',
    otherEmails: [{ address: 'office@example.invalid', type: 'WORK' }],
  });
  const [, row] = clientCsv([typed], [], new Map(), 'UTC').csv.replace(/^﻿/, '').split('\r\n');
  // Email, then Main, Mobile, Home, Work, Fax and Other phone.
  assert.ok(
    row.includes(
      '"asha@example.invalid, office@example.invalid","555 0103","555 0100; 555 0101","","","555 0102","","1 Example Road',
    ),
    row,
  );
  const card = clientVcards([typed]);
  for (const line of [
    'EMAIL;TYPE=INTERNET,HOME:asha@example.invalid',
    'EMAIL;TYPE=INTERNET,WORK:office@example.invalid',
    'TEL;TYPE=CELL:555 0100',
    'TEL;TYPE=CELL:555 0101',
    'TEL;TYPE=FAX:555 0102',
    'TEL;TYPE=VOICE:555 0103',
  ])
    assert.ok(card.includes(`${line}\r\n`), line);
});
