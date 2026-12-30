import assert from 'node:assert/strict';
import test from 'node:test';
import { presentClientFile, type ClientFileRow } from './client-files';

const people = new Map([['u1', { id: 'u1', name: 'Asha Office' }]]);
const places = new Map([
  ['p1', { id: 'p1', name: 'Main house', address: '12 Lake Road', city: 'Pune', postalCode: '411001' }],
]);
const base: ClientFileRow = {
  kind: 'ATTACHMENT',
  id: 'f1',
  fileName: 'survey.pdf',
  contentType: 'application/pdf',
  size: 2048,
  addedAt: new Date('2026-10-17T05:00:00Z'),
  addedById: 'u1',
  sourceKind: 'CLIENT',
  sourceId: null,
  number: null,
  title: null,
  propertyId: null,
  formName: null,
  noteId: null,
};

test('Files and media: a client file names who added it and opens through the attachment route', () => {
  assert.deepEqual(presentClientFile(base, people, places), {
    id: 'f1',
    kind: 'ATTACHMENT',
    fileName: 'survey.pdf',
    contentType: 'application/pdf',
    size: 2048,
    addedAt: new Date('2026-10-17T05:00:00Z'),
    addedBy: 'Asha Office',
    source: { kind: 'CLIENT', id: null, number: null, title: null, formName: null, note: false },
    property: null,
    downloadPath: 'attachments/f1/download',
  });
  assert.equal(
    presentClientFile({ ...base, addedById: 'gone' }, people, places).addedBy,
    null,
    'a removed user is not named',
  );
});

test('Job files and checklist images carry their job or request, the property address and the form', () => {
  const job = presentClientFile(
    {
      ...base,
      id: 'f2',
      sourceKind: 'JOB',
      sourceId: 'j1',
      number: 14,
      title: 'Roof repair',
      propertyId: 'p1',
      size: 10n as unknown as number,
    },
    people,
    places,
  );
  assert.deepEqual(
    [job.source, job.property, job.size],
    [
      { kind: 'JOB', id: 'j1', number: 14, title: 'Roof repair', formName: null, note: false },
      { id: 'p1', name: 'Main house', address: '12 Lake Road, Pune, 411001' },
      10,
    ],
  );
  const image = presentClientFile(
    {
      ...base,
      kind: 'CHECKLIST_IMAGE',
      id: 'a1',
      fileName: 'gate.png',
      contentType: 'image/png',
      sourceKind: 'REQUEST',
      sourceId: 'r1',
      title: 'Hedge',
      propertyId: 'missing',
      formName: 'Site survey',
    },
    people,
    places,
  );
  assert.deepEqual(
    [image.source.kind, image.source.formName, image.property, image.downloadPath],
    ['REQUEST', 'Site survey', null, 'checklist-assets/a1/download'],
  );
});

test('A file on a note names the record the note is on and opens through the attachment route', () => {
  const quoteNote = presentClientFile(
    {
      ...base,
      id: 'f3',
      sourceKind: 'QUOTE',
      sourceId: 'q1',
      number: 7,
      title: 'Spring clean-up',
      propertyId: 'p1',
      noteId: 'n1',
    },
    people,
    places,
  );
  assert.deepEqual(
    [quoteNote.source, quoteNote.property?.id, quoteNote.downloadPath],
    [
      { kind: 'QUOTE', id: 'q1', number: 7, title: 'Spring clean-up', formName: null, note: true },
      'p1',
      'attachments/f3/download',
    ],
  );
  const clientNote = presentClientFile({ ...base, id: 'f4', noteId: 'n2' }, people, places);
  assert.deepEqual(clientNote.source, {
    kind: 'CLIENT',
    id: null,
    number: null,
    title: null,
    formName: null,
    note: true,
  });
});
