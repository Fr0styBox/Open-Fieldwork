import assert from 'node:assert/strict';
import test from 'node:test';
import { describeLinks, downstreamOf, linkTargets, noteOwner, orderNotes } from './record-notes';

const blank = { jobId: null, clientId: null, requestId: null, quoteId: null, invoiceId: null };

test('A note names the one record it belongs to', () => {
  assert.deepEqual(
    [
      noteOwner({ ...blank, clientId: 'c1' }),
      noteOwner({ ...blank, requestId: 'r1' }),
      noteOwner({ ...blank, quoteId: 'q1' }),
      noteOwner({ ...blank, jobId: 'j1' }),
      noteOwner({ ...blank, invoiceId: 'i1' }),
    ],
    [
      { kind: 'CLIENT', id: 'c1' },
      { kind: 'REQUEST', id: 'r1' },
      { kind: 'QUOTE', id: 'q1' },
      { kind: 'JOB', id: 'j1' },
      { kind: 'INVOICE', id: 'i1' },
    ],
  );
  assert.throws(() => noteOwner(blank), /no record/);
});

test('Pinned notes come first, newest pin first, then the newest notes', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 9, 17, 6, minute));
  const notes = [
    { id: 'a', pinnedAt: null, createdAt: at(1) },
    { id: 'b', pinnedAt: at(30), createdAt: at(2) },
    { id: 'c', pinnedAt: null, createdAt: at(9) },
    { id: 'd', pinnedAt: at(40), createdAt: at(3) },
    { id: 'e', pinnedAt: null, createdAt: at(9) },
  ];
  assert.deepEqual(
    orderNotes(notes).map((note) => note.id),
    ['d', 'b', 'c', 'e', 'a'],
  );
});

test('Linked to related: the places a note shows on', () => {
  assert.deepEqual(downstreamOf.CLIENT, ['REQUEST', 'QUOTE', 'JOB', 'INVOICE']);
  assert.deepEqual(
    [
      linkTargets('CLIENT', undefined, undefined),
      linkTargets('QUOTE', true, undefined),
      linkTargets('REQUEST', false, undefined),
      linkTargets('INVOICE', undefined, undefined),
    ],
    [['REQUEST', 'QUOTE', 'JOB', 'INVOICE'], ['JOB', 'INVOICE'], [], []],
    'every later record by default, or none',
  );
  assert.deepEqual(
    linkTargets('CLIENT', undefined, ['JOB', 'QUOTE', 'JOB']),
    ['QUOTE', 'JOB'],
    'record order, once each',
  );
  assert.deepEqual(linkTargets('CLIENT', true, ['INVOICE']), ['INVOICE']);
  assert.throws(() => linkTargets('QUOTE', undefined, ['REQUEST']), /A quote note can show on jobs and invoices only/);
  assert.throws(() => linkTargets('JOB', undefined, ['QUOTE']), /A job note can show on invoices only/);
  assert.throws(() => linkTargets('INVOICE', undefined, ['JOB']), /An invoice note shows on no other record/);
  assert.throws(() => linkTargets('CLIENT', false, ['JOB']), /An unlinked note shows nowhere else/);
  assert.throws(() => linkTargets('CLIENT', true, []), /Choose where the note shows/);
  assert.deepEqual(
    [
      describeLinks('CLIENT', ['REQUEST', 'QUOTE', 'JOB', 'INVOICE']),
      describeLinks('CLIENT', ['QUOTE', 'JOB']),
      describeLinks('REQUEST', ['INVOICE']),
      describeLinks('JOB', []),
    ],
    ['Shown on related work', 'Shown on quotes and jobs', 'Shown on invoices', 'Not shown on related work'],
  );
});
