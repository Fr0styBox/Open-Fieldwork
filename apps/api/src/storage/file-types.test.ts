import assert from 'node:assert/strict';
import test from 'node:test';
import { ATTACHMENT_MAX_BYTES, attachmentTypeList, nameMatchesType, opensInBrowser } from './file-types';

test('The supported attachment types, their extensions and what opens in the browser', () => {
  assert.equal(ATTACHMENT_MAX_BYTES, 500_000_000);
  assert.equal(attachmentTypeList.length, 18);
  assert.ok(
    !attachmentTypeList.some((type) =>
      ['text/html', 'image/svg+xml', 'video/quicktime', 'application/zip'].includes(type),
    ),
    'nothing outside the supported list (and Excel)',
  );
  assert.deepEqual(
    [
      nameMatchesType('Quote.DOCX', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      nameMatchesType('roof.jpg', 'image/jpeg'),
      nameMatchesType('roof.jpeg', 'image/jpeg'),
      nameMatchesType('walkthrough.mp4', 'video/mp4'),
    ],
    [true, true, true, true],
  );
  assert.deepEqual(
    [
      nameMatchesType('page.html', 'text/plain'),
      nameMatchesType('run.exe', 'video/mp4'),
      nameMatchesType('notes', 'text/plain'),
      nameMatchesType('photo.png.exe', 'image/png'),
    ],
    [false, false, false, false],
    'the saved name must match the declared type',
  );
  assert.deepEqual(
    ['image/png', 'application/pdf', 'video/mp4', 'audio/wav', 'text/plain', 'text/csv', 'application/msword'].map(
      opensInBrowser,
    ),
    [true, true, true, true, false, false, false],
  );
});
