import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  checkCompanySettings,
  companySettingsFields,
  dateLocale,
  documentDateOptions,
  hourCycle,
  publicCompanyContact,
  readBusinessHours,
  taxRegistrationLine,
} from './company-settings';
import { renderDocumentPdf } from '../documents/pdf-renderer';
import type { PublicDocument } from '../documents/document-model';
import { appointmentValues } from '../reminders/appointment-policy';

const fields = z.object(companySettingsFields).strict();
const week = {
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '08:00', close: '17:00' },
  wed: { open: '08:00', close: '17:00' },
  thu: { open: '08:00', close: '17:00' },
  fri: { open: '08:00', close: '16:30' },
  sat: { open: '09:00', close: '13:00' },
  sun: null,
};

test('company settings input trims, clears empty values and validates websites and hours', () => {
  const parsed = fields.parse({
    website: '  https://greenway.example.invalid  ',
    taxRegistrationName: ' GSTIN ',
    taxRegistrationNumber: '',
    dateFormat: 'DMY',
    timeFormat: '24',
    businessHours: week,
  });
  assert.deepEqual(
    [parsed.website, parsed.taxRegistrationName, parsed.taxRegistrationNumber, parsed.dateFormat, parsed.timeFormat],
    ['https://greenway.example.invalid', 'GSTIN', null, 'DMY', '24'],
  );
  for (const invalid of [
    { website: 'greenway.example' },
    { website: 'https://green way.example' },
    { website: `https://${'x'.repeat(300)}.example` },
    { businessHours: { ...week, sun: undefined } },
    { businessHours: { ...week, holiday: null } },
    { businessHours: { ...week, mon: { open: '17:00', close: '08:00' } } },
    { businessHours: { ...week, tue: { open: '8am', close: '17:00' } } },
    { dateFormat: 'ISO' },
    { timeFormat: 'am' },
    { taxRegistrationNumber: '9'.repeat(61) },
  ])
    assert.equal(fields.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 80));
});

test('a tax registration needs both parts and shown hours need hours', () => {
  const base = {
    businessHours: null,
    showBusinessHours: false,
    taxRegistrationName: null,
    taxRegistrationNumber: null,
  };
  assert.doesNotThrow(() => checkCompanySettings(base));
  assert.doesNotThrow(() =>
    checkCompanySettings({
      ...base,
      taxRegistrationName: 'VAT',
      taxRegistrationNumber: 'GB123456789',
      businessHours: week,
      showBusinessHours: true,
    }),
  );
  assert.throws(() => checkCompanySettings({ ...base, taxRegistrationNumber: 'GB123456789' }), BadRequestException);
  assert.throws(() => checkCompanySettings({ ...base, showBusinessHours: true }), /Set business hours/);
});

test('clients see no private address and hours only when shown', () => {
  const company = {
    name: 'Greenway',
    email: null,
    phone: '+91 20 5550 0100',
    address: '12 Synthetic Road',
    website: 'https://greenway.example.invalid',
    keepAddressPrivate: true,
    businessHours: week,
    showBusinessHours: false,
    currency: 'INR',
  };
  assert.deepEqual(publicCompanyContact(company), {
    name: 'Greenway',
    email: null,
    phone: '+91 20 5550 0100',
    website: 'https://greenway.example.invalid',
    currency: 'INR',
    address: null,
    businessHours: null,
  });
  assert.deepEqual(
    publicCompanyContact({ ...company, keepAddressPrivate: false, showBusinessHours: true }).businessHours,
    week,
  );
  assert.equal(readBusinessHours({ mon: null }), null, 'malformed stored hours read as not set');
});

test('formats map to locales and hour cycles; registrations read as one line', () => {
  assert.deepEqual(
    [dateLocale('MDY', 'en-GB'), dateLocale('DMY', 'en-US'), dateLocale(null, 'en-GB')],
    ['en-US', 'en-GB', 'en-GB'],
  );
  assert.deepEqual([hourCycle('24'), hourCycle('12'), hourCycle(null)], ['h23', 'h12', undefined]);
  assert.equal(
    taxRegistrationLine({ taxRegistrationName: 'GSTIN', taxRegistrationNumber: '27ABCDE1234F1Z5' }),
    'GSTIN: 27ABCDE1234F1Z5',
  );
  assert.equal(taxRegistrationLine({ taxRegistrationName: null, taxRegistrationNumber: null }), null);
  const values = appointmentValues({
    companyName: 'Greenway',
    clientName: 'Rowan',
    kind: 'VISIT',
    startAt: new Date('2026-10-20T08:30:00Z'),
    endAt: new Date('2026-10-20T09:30:00Z'),
    timeZone: 'Asia/Kolkata',
    address: null,
    jobTitle: null,
    dateFormat: 'DMY',
    timeFormat: '24',
  });
  assert.match(values.appointment_date, /^Tuesday,? 20 October 2026$/, 'day first');
  assert.deepEqual([values.appointment_time, values.end_time], ['14:00', '15:00']);
  const us = appointmentValues({
    companyName: 'Greenway',
    clientName: 'Rowan',
    kind: 'VISIT',
    startAt: new Date('2026-10-20T08:30:00Z'),
    endAt: new Date('2026-10-20T09:30:00Z'),
    timeZone: 'Asia/Kolkata',
    address: null,
    jobTitle: null,
  });
  assert.deepEqual(
    [us.appointment_date, us.appointment_time],
    ['Tuesday, October 20, 2026', '2:00 PM'],
    'defaults are unchanged',
  );
});

test('invoices print the tax registration at the bottom and documents carry the website', async () => {
  const document: PublicDocument = {
    kind: 'invoice',
    number: 21,
    status: 'ISSUED',
    createdAt: new Date('2026-10-15T08:00:00Z'),
    dueAt: null,
    generatedAt: new Date('2026-10-15T08:00:00Z'),
    paidCents: 0,
    company: {
      name: 'Greenway Services',
      email: null,
      phone: null,
      address: null,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    },
    client: { name: 'Rowan', email: null, phone: null, billingAddress: null },
    property: null,
    lineItems: [{ name: 'Garden maintenance', quantity: '1', unitPriceCents: 10000, taxable: true, totalCents: 10000 }],
    subtotalCents: 10000,
    discountCents: 0,
    taxBps: 0,
    taxCents: 0,
    totalCents: 10000,
  };
  const plain = await renderDocumentPdf(document);
  const registered = await renderDocumentPdf({
    ...document,
    company: { ...document.company, taxRegistration: 'GSTIN: 27ABCDE1234F1Z5' },
  });
  assert.ok(registered.length > plain.length, 'the registration line adds content');
  const quote = await renderDocumentPdf({
    ...document,
    kind: 'quote',
    company: { ...document.company, taxRegistration: 'GSTIN: 27ABCDE1234F1Z5' },
  });
  const plainQuote = await renderDocumentPdf({ ...document, kind: 'quote' });
  assert.equal(quote.length, plainQuote.length, 'quotes do not print the registration (only invoices carry it)');
  const website = await renderDocumentPdf({
    ...document,
    company: { ...document.company, website: 'https://greenway.example.invalid' },
  });
  assert.ok(website.length > plain.length, 'the website is printed with the company details');
  assert.equal((registered.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
});

test('Numeric documents dates', () => {
  const day = new Date('2026-01-31T05:30:00Z');
  const print = (format: string | null) =>
    new Intl.DateTimeFormat(dateLocale(format, 'en-GB'), {
      timeZone: 'Asia/Kolkata',
      ...documentDateOptions(format),
    }).format(day);
  assert.deepEqual(['MDY_NUMERIC', 'DMY_NUMERIC', 'YMD', 'MDY', 'DMY', null].map(print), [
    '01/31/2026',
    '31/01/2026',
    '2026-01-31',
    'Jan 31, 2026',
    '31 Jan 2026',
    '31 Jan 2026',
  ]);
  assert.equal(companySettingsFields.dateFormat.safeParse('YMD').success, true);
  assert.equal(companySettingsFields.dateFormat.safeParse('ISO').success, false);
});
