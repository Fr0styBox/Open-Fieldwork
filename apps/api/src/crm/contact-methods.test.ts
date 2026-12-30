import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  allEmails,
  allPhones,
  contactMethodsInput,
  mergedOtherMethods,
  otherContactMatches,
  phoneKey,
  resolveContactMethods,
  type ContactMethods,
} from './contact-methods';

const none: ContactMethods = {
  phone: null,
  phoneType: 'MAIN',
  phoneReceivesMessages: false,
  email: null,
  emailType: 'MAIN',
  otherPhones: [],
  otherEmails: [],
};
const input = z.object(contactMethodsInput).strict();

test('Typed phones and emails, the first in phone and email and the others in order', () => {
  assert.deepEqual(
    input.parse({
      otherPhones: [{ number: ' 555 0101 ' }],
      otherEmails: [{ address: 'office@example.invalid', type: 'WORK' }],
    }),
    {
      otherPhones: [{ number: '555 0101', type: 'MAIN', receivesMessages: false }],
      otherEmails: [{ address: 'office@example.invalid', type: 'WORK' }],
    },
  );
  for (const bad of [
    { phoneType: 'PAGER' },
    { emailType: 'MOBILE' },
    { otherEmails: [{ address: 'office' }] },
    { otherPhones: Array.from({ length: 11 }, (_, index) => ({ number: `555 01${index}` })) },
    { otherPhones: [{ number: 'x', note: 'y' }] },
  ])
    assert.throws(() => input.parse(bad), JSON.stringify(bad));
  const created = resolveContactMethods({
    phone: '555 0100',
    phoneType: 'MOBILE',
    phoneReceivesMessages: true,
    email: '',
    otherPhones: [{ number: '555 0101', type: 'HOME', receivesMessages: false }],
  });
  assert.deepEqual(
    created,
    {
      ...none,
      phone: '555 0100',
      phoneType: 'MOBILE',
      phoneReceivesMessages: true,
      otherPhones: [{ number: '555 0101', type: 'HOME', receivesMessages: false }],
    },
    'an empty email is no email',
  );
  assert.deepEqual(
    allPhones({ ...created, email: null, emailType: 'MAIN' } as ContactMethods).map((row) => row.type),
    ['MOBILE', 'HOME'],
  );
  assert.deepEqual(
    allEmails({
      ...none,
      email: 'a@example.invalid',
      otherEmails: [{ address: 'b@example.invalid', type: 'WORK' }],
    }).map((row) => row.address),
    ['a@example.invalid', 'b@example.invalid'],
  );
});

test('Changes merge; clearing the first moves the next one up; duplicates are refused', () => {
  const current: ContactMethods = {
    ...none,
    phone: '555 0100',
    phoneReceivesMessages: true,
    email: 'a@example.invalid',
    otherPhones: [{ number: '555 0101', type: 'WORK', receivesMessages: false }],
    otherEmails: [{ address: 'b@example.invalid', type: 'WORK' }],
  };
  assert.deepEqual(resolveContactMethods({}, current), {}, 'nothing given changes nothing');
  assert.deepEqual(resolveContactMethods({ phone: '' }, current), {
    ...current,
    phone: '555 0101',
    phoneType: 'WORK',
    phoneReceivesMessages: false,
    otherPhones: [],
  });
  assert.deepEqual(resolveContactMethods({ email: '' }, current), {
    ...current,
    email: 'b@example.invalid',
    emailType: 'WORK',
    otherEmails: [],
  });
  assert.equal(
    resolveContactMethods({ phone: '', otherPhones: [] }, current).phoneReceivesMessages,
    false,
    'no phone receives no messages',
  );
  assert.throws(
    () =>
      resolveContactMethods(
        { otherPhones: [{ number: '555-0100', type: 'MOBILE', receivesMessages: false }] },
        current,
      ),
    BadRequestException,
  );
  assert.throws(
    () => resolveContactMethods({ otherEmails: [{ address: 'A@example.invalid', type: 'OTHER' }] }, current),
    BadRequestException,
  );
  assert.equal(phoneKey('+91 555-0100'), '915550100');
  assert.equal(phoneKey(' Ext '), 'ext');
});

test("With a merge adds the secondary's other phones and emails the primary does not have", () => {
  const primary = {
    ...none,
    phone: '555 0100',
    email: 'a@example.invalid',
    otherPhones: [{ number: '555 0101', type: 'WORK' as const, receivesMessages: false }],
  };
  const secondary = {
    ...none,
    phone: '555 0200',
    email: 'c@example.invalid',
    otherPhones: [
      { number: '555-0101', type: 'HOME' as const, receivesMessages: false },
      { number: '555 0202', type: 'MOBILE' as const, receivesMessages: true },
    ],
    otherEmails: [
      { address: 'A@example.invalid', type: 'WORK' as const },
      { address: 'd@example.invalid', type: 'PERSONAL' as const },
    ],
  };
  const merged = mergedOtherMethods(primary, secondary, ['555 0200'], ['c@example.invalid']);
  assert.deepEqual(merged, {
    data: { otherPhones: [primary.otherPhones[0], secondary.otherPhones[1]], otherEmails: [secondary.otherEmails[1]] },
    added: 2,
    overflow: [],
  });
  assert.equal(mergedOtherMethods(primary, { ...secondary, otherPhones: [], otherEmails: [] }, [], []), null);
  const full = {
    ...primary,
    otherPhones: Array.from({ length: 10 }, (_, index) => ({
      number: `555 03${String(index).padStart(2, '0')}`,
      type: 'OTHER' as const,
      receivesMessages: false,
    })),
  };
  assert.deepEqual(
    mergedOtherMethods(full, secondary, [], [])?.overflow,
    ['Other phones: Home 555-0101, Mobile 555 0202'],
    'beyond ten, kept as a note line',
  );
});

test('Searching other phones and emails treats %, _ and backslash as plain characters', async () => {
  const patterns: unknown[] = [];
  const db = {
    $queryRaw: async <T>(query: { values: unknown[] }) => {
      patterns.push(query.values[1]);
      return [{ id: 'client-1' }] as T;
    },
  };
  assert.deepEqual(await otherContactMatches(db, 'company-1', 'first_last'), ['client-1']);
  await otherContactMatches(db, 'company-1', '50%');
  await otherContactMatches(db, 'company-1', 'a\\b');
  await otherContactMatches(db, 'company-1', '555 0101');
  assert.deepEqual(patterns, ['%first\\_last%', '%50\\%%', '%a\\\\b%', '%555 0101%']);
});
