import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import {
  chooseRecipients,
  otherAddresses,
  recipientChoiceInput,
  recipientPayload,
  sendAddresses,
} from './recipient-choice';

// Who one email goes to.
const usual = [
  { name: 'Mira', email: 'Mira@Example.invalid', source: 'PRIMARY' },
  { name: 'Accounts', email: 'accounts@example.invalid', source: 'CONTACT' },
];
const refused = (fn: () => unknown, message: string) =>
  assert.throws(fn, (error: unknown) => error instanceof BadRequestException && error.message === message);

test('without a choice the email goes to its usual recipients', () => {
  assert.deepEqual(chooseRecipients(usual), { kept: usual, others: [], leaveOut: [] });
  assert.deepEqual(chooseRecipients([], null), { kept: [], others: [], leaveOut: [] }, 'an offline send stays valid');
});

test('the sender leaves people out and adds other addresses, each once', () => {
  const chosen = chooseRecipients(usual, {
    leaveOut: ['mira@example.invalid'],
    others: ['Office@Example.invalid', 'office@example.invalid', 'site@example.invalid'],
  });
  assert.deepEqual(
    chosen.kept.map((recipient) => recipient.email),
    ['accounts@example.invalid'],
  );
  assert.deepEqual(chosen.others, ['Office@Example.invalid', 'site@example.invalid']);
  assert.deepEqual(chosen.leaveOut, ['mira@example.invalid'], 'kept in lower case');
  assert.deepEqual(recipientPayload(chosen), {
    leaveOut: ['mira@example.invalid'],
    otherTo: ['Office@Example.invalid', 'site@example.invalid'],
  });
  assert.deepEqual(recipientPayload({ leaveOut: [], others: [] }), {});
  const onlyOthers = chooseRecipients(usual, {
    leaveOut: ['mira@example.invalid', 'accounts@example.invalid'],
    others: ['site@example.invalid'],
  });
  assert.deepEqual([onlyOthers.kept, onlyOthers.others], [[], ['site@example.invalid']], 'only other addresses');
});

test('a choice cannot leave out a stranger, add a recipient twice or leave nobody', () => {
  refused(
    () => chooseRecipients(usual, { leaveOut: ['someone@example.invalid'] }),
    "someone@example.invalid is not one of this email's recipients",
  );
  refused(
    () => chooseRecipients(usual, { others: ['ACCOUNTS@example.invalid'] }),
    'ACCOUNTS@example.invalid already receives this email',
  );
  refused(
    () => chooseRecipients(usual, { leaveOut: ['mira@example.invalid', 'accounts@example.invalid'] }),
    'Choose at least one recipient',
  );
  assert.equal(recipientChoiceInput.safeParse({ others: ['not an address'] }).success, false);
  assert.equal(
    recipientChoiceInput.safeParse({ others: Array.from({ length: 11 }, (_, index) => `a${index}@example.invalid`) })
      .success,
    false,
    'at most ten',
  );
  assert.equal(recipientChoiceInput.safeParse({ others: [], cc: [] }).success, false);
});

test('when the email goes out: pinned people as they are, current ones without those left out, then added addresses', () => {
  const payload = {
    leaveOut: ['mira@example.invalid'],
    otherTo: ['site@example.invalid', 'Accounts@example.invalid', 7],
  };
  assert.deepEqual(otherAddresses(payload), ['site@example.invalid', 'Accounts@example.invalid']);
  assert.deepEqual(
    sendAddresses(['accounts@example.invalid'], payload, false),
    ['accounts@example.invalid', 'site@example.invalid'],
    'pinned, and an added address already there once',
  );
  assert.deepEqual(sendAddresses(['Mira@Example.invalid', 'accounts@example.invalid'], payload, true), [
    'accounts@example.invalid',
    'site@example.invalid',
  ]);
  assert.deepEqual(sendAddresses(['mira@example.invalid'], {}, true), ['mira@example.invalid']);
  assert.deepEqual(otherAddresses(null), []);
});
