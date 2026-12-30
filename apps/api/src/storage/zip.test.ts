import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { archiveNames, zipStore, zipStoreSize } from './zip';

/** A strict reader for what zipStore writes: the central directory, then each local header and its data. */
function readZip(zip: Buffer) {
  const endAt = zip.length - 22;
  assert.equal(zip.readUInt32LE(endAt), 0x06054b50, 'end of central directory');
  const count = zip.readUInt16LE(endAt + 10),
    size = zip.readUInt32LE(endAt + 12),
    start = zip.readUInt32LE(endAt + 16);
  assert.equal(start + size, endAt, 'the directory ends where the end record starts');
  const files: { name: string; data: Buffer; flags: number }[] = [];
  let at = start;
  for (let index = 0; index < count; index++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50, 'central header');
    const flags = zip.readUInt16LE(at + 8),
      method = zip.readUInt16LE(at + 10),
      crc = zip.readUInt32LE(at + 16);
    const length = zip.readUInt32LE(at + 20),
      nameLength = zip.readUInt16LE(at + 28),
      local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    assert.equal(method, 0, 'stored');
    assert.equal(zip.readUInt32LE(local), 0x04034b50, 'local header');
    assert.equal(zip.readUInt32LE(local + 14), crc, 'the local and central checksums agree');
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(dataAt, dataAt + length);
    assert.equal(crc32(data) >>> 0, crc, `${name} checksum`);
    files.push({ name, data, flags });
    at += 46 + nameLength;
  }
  return files;
}

test('Files and Media Library: a stored ZIP of the files with UTF-8 names', () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
    pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
  const zip = zipStore([
    { name: 'gate.png', data: png, modified: new Date(2026, 9, 17, 10, 30, 14) },
    { name: 'Plán – site.pdf', data: pdf, modified: new Date(1975, 0, 1) },
    { name: 'empty.txt', data: Buffer.alloc(0), modified: new Date() },
  ]);
  const files = readZip(zip);
  assert.deepEqual(
    files.map((file) => [file.name, file.data.toString('hex'), file.flags & 0x0800]),
    [
      ['gate.png', png.toString('hex'), 0x0800],
      ['Plán – site.pdf', pdf.toString('hex'), 0x0800],
      ['empty.txt', '', 0x0800],
    ],
  );
  assert.equal(readZip(zipStore([])).length, 0, 'an empty archive is still valid');
});

test('Archive names are plain and unique', () => {
  assert.deepEqual(
    archiveNames([
      'gate.png',
      'Gate.png',
      'gate.png',
      '../../etc/passwd',
      'a/b\\c:d.pdf',
      '',
      '...hidden',
      'notes',
      'notes',
    ]),
    ['gate.png', 'Gate (2).png', 'gate (3).png', 'etc_passwd', 'a_b_c_d.pdf', 'file', 'hidden', 'notes', 'notes (2)'],
  );
});

test('Export files: the size of an archive is known before its files are read', () => {
  const entries = [
    { name: 'gate.png', data: Buffer.from('abc'), modified: new Date(2026, 9, 18) },
    { name: 'plan (2).pdf', data: Buffer.alloc(1000, 1), modified: new Date(2026, 9, 18) },
    { name: 'naïve façade.jpg', data: Buffer.alloc(0), modified: new Date(2026, 9, 18) },
  ];
  assert.equal(
    zipStoreSize(entries.map((entry) => ({ name: entry.name, size: entry.data.length }))),
    zipStore(entries).length,
  );
  assert.equal(zipStoreSize([]), zipStore([]).length);
});
