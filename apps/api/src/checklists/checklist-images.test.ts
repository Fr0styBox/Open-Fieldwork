import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { encode } from 'jpeg-js';
import { imageDimensions, validateChecklistImage, validateChecklistImageBytes } from './checklist-images';

function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name: string, data: Buffer) {
  const kind = Buffer.from(name),
    result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  kind.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([kind, data])), result.length - 4);
  return result;
}
function png(raw = Buffer.from([0, 20, 30, 40]), compressed = deflateSync(raw)) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function jpeg() {
  return encode({ data: Buffer.from([20, 30, 40, 255]), width: 1, height: 1 }, 80).data;
}

test('PNG validation verifies CRC, complete compressed scanlines, filters and terminal chunks', () => {
  assert.deepEqual(validateChecklistImageBytes(png(), 'image/png'), { width: 1, height: 1 });
  const badCrc = png();
  badCrc[45] ^= 1;
  assert.throws(() => validateChecklistImageBytes(badCrc, 'image/png'), /checksum/);
  assert.throws(() => validateChecklistImageBytes(png(undefined, Buffer.from('bad compressed image')), 'image/png'));
  assert.throws(() => validateChecklistImageBytes(png(Buffer.from([0, 10, 20])), 'image/png'), /compressed image/);
  assert.throws(() => validateChecklistImageBytes(png(Buffer.from([5, 10, 20, 30])), 'image/png'), /scanline filter/);
  assert.throws(
    () => validateChecklistImageBytes(Buffer.concat([png(), Buffer.from('tail')]), 'image/png'),
    /trailing/,
  );
  assert.throws(() => validateChecklistImageBytes(png().subarray(0, -12), 'image/png'), /Truncated/);
});

test('JPEG validation strictly decodes entropy after bounding dimensions', () => {
  const bytes = jpeg();
  assert.deepEqual(validateChecklistImageBytes(bytes, 'image/jpeg'), { width: 1, height: 1 });
  const scan = bytes.indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(scan > 0);
  const truncated = Buffer.concat([bytes.subarray(0, scan + 4), Buffer.from([0xff, 0xd9])]);
  // This still has an intact SOF and terminal EOI, so header-only validation passes.
  assert.deepEqual(imageDimensions(truncated, 'image/jpeg'), { width: 1, height: 1 });
  assert.throws(() => validateChecklistImageBytes(truncated, 'image/jpeg'));
  const oversized = png();
  oversized.writeUInt32BE(10001, 16);
  assert.throws(() => validateChecklistImageBytes(oversized, 'image/png'), /dimension/);
});

test('upload validation runs real PNG/JPEG decoding in bounded workers and preserves caller buffers', async () => {
  const bytes = png(),
    original = Buffer.from(bytes);
  assert.deepEqual(await validateChecklistImage(bytes, 'image/png'), { width: 1, height: 1 });
  assert.deepEqual(bytes, original);
  assert.deepEqual(await validateChecklistImage(jpeg(), 'image/jpeg'), { width: 1, height: 1 });
  await assert.rejects(
    () => validateChecklistImage(png(undefined, Buffer.from('corrupt')), 'image/png'),
    /could not be decoded/,
  );
});
