import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { decode } from 'jpeg-js';
export function imageDimensions(bytes: Buffer, contentType: string): { width: number; height: number } {
  let width = 0,
    height = 0;
  if (contentType === 'image/png') {
    if (
      bytes.length < 33 ||
      !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.toString('ascii', 12, 16) !== 'IHDR'
    )
      throw new BadRequestException('Invalid PNG bytes');
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (contentType === 'image/jpeg') {
    if (
      bytes.length < 4 ||
      bytes[0] !== 255 ||
      bytes[1] !== 216 ||
      bytes[bytes.length - 2] !== 255 ||
      bytes[bytes.length - 1] !== 217
    )
      throw new BadRequestException('Invalid JPEG bytes');
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset++] !== 255) throw new BadRequestException('Invalid JPEG segment');
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++]!;
      if (marker === 218 || marker === 217) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) throw new BadRequestException('Truncated JPEG');
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (length < 8) throw new BadRequestException('Invalid JPEG frame');
        height = bytes.readUInt16BE(offset + 3);
        width = bytes.readUInt16BE(offset + 5);
        break;
      }
      offset += length;
    }
  } else throw new BadRequestException('Only PNG and JPEG are supported');
  if (!width || !height || width > 10000 || height > 10000 || width * height > 25000000)
    throw new BadRequestException('Image exceeds decoded dimension or pixel limits');
  return { width, height };
}

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_INFLATED = 100 * 1024 * 1024;
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes: Buffer) {
  let result = 0xffffffff;
  for (const byte of bytes) result = crcTable[(result ^ byte) & 0xff]! ^ (result >>> 8);
  return (result ^ 0xffffffff) >>> 0;
}
function invalid(reason: string): never {
  throw new BadRequestException(reason);
}
function validatePng(bytes: Buffer, width: number, height: number) {
  let offset = 8,
    depth = 0,
    color = -1,
    interlace = 0,
    paletteSize = 0;
  let header = false,
    ended = false,
    dataStarted = false,
    dataEnded = false;
  const compressed: Buffer[] = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset),
      name = bytes.toString('ascii', offset + 4, offset + 8);
    if (length > MAX_BYTES || offset + 12 + length > bytes.length || !/^[A-Za-z]{4}$/.test(name))
      invalid('Invalid PNG chunk');
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== bytes.readUInt32BE(offset + 8 + length))
      invalid('Invalid PNG checksum');
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (!header && name !== 'IHDR') invalid('PNG header must be first');
    if (name === 'IHDR') {
      if (header || length !== 13 || data[10] !== 0 || data[11] !== 0 || ![0, 1].includes(data[12]!))
        invalid('Invalid PNG header');
      header = true;
      depth = data[8]!;
      color = data[9]!;
      interlace = data[12]!;
      const allowed: Record<number, number[]> = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16],
      };
      if (!allowed[color]?.includes(depth)) invalid('Unsupported PNG color format');
    } else if (name === 'PLTE') {
      if (dataStarted || paletteSize || !length || length % 3 || length > 768 || [0, 4].includes(color))
        invalid('Invalid PNG palette');
      paletteSize = length / 3;
      if (color === 3 && paletteSize > 2 ** depth) invalid('PNG palette exceeds bit depth');
    } else if (name === 'IDAT') {
      if (dataEnded || (color === 3 && !paletteSize)) invalid('Invalid PNG image data order');
      dataStarted = true;
      compressed.push(data);
    } else if (name === 'IEND') {
      if (length || !dataStarted) invalid('Invalid PNG end marker');
      ended = true;
      offset += length + 12;
      break;
    } else {
      if (dataStarted) dataEnded = true;
      if (name[0] === name[0]!.toUpperCase()) invalid('Unsupported critical PNG chunk');
      if (
        name === 'tRNS' &&
        (dataStarted ||
          (color === 0
            ? length !== 2
            : color === 2
              ? length !== 6
              : color === 3
                ? !paletteSize || length > paletteSize
                : true))
      )
        invalid('Invalid PNG transparency');
      const fixedLengths: Record<string, number> = { gAMA: 4, cHRM: 32, sRGB: 1, pHYs: 9, tIME: 7 };
      if (fixedLengths[name] && length !== fixedLengths[name]) invalid('Invalid PNG metadata');
    }
    offset += length + 12;
  }
  if (!ended || offset !== bytes.length) invalid('Truncated PNG or trailing bytes');
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color]!;
  const passes = interlace
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  const layouts = passes.map(([x, y, dx, dy]) => {
    const columns = Math.max(0, Math.ceil((width - x!) / dx!)),
      rows = Math.max(0, Math.ceil((height - y!) / dy!));
    return { columns, rows: columns ? rows : 0, rowBytes: Math.ceil((columns * channels * depth) / 8) };
  });
  const expected = layouts.reduce((sum, pass) => sum + pass.rows * (pass.rowBytes + 1), 0);
  if (!expected || expected > MAX_INFLATED) invalid('PNG decoded byte limit exceeded');
  // Node's runtime info=true result is not represented by the installed overload.
  const inflated = inflateSync(Buffer.concat(compressed), { maxOutputLength: expected, info: true }) as unknown as {
    buffer: Buffer;
    engine: { bytesWritten: number };
  };
  const raw = inflated.buffer;
  if (
    raw.length !== expected ||
    inflated.engine.bytesWritten !== compressed.reduce((sum, chunk) => sum + chunk.length, 0)
  )
    invalid('Invalid PNG compressed image data');
  let position = 0;
  for (const layout of layouts) {
    let previous = Buffer.alloc(layout.rowBytes);
    for (let row = 0; row < layout.rows; row++) {
      const filter = raw[position++]!;
      if (filter > 4) invalid('Invalid PNG scanline filter');
      const current = raw.subarray(position, position + layout.rowBytes);
      if (color === 3) {
        // Palette values are meaningful only after reversing the PNG filters.
        for (let index = 0; index < current.length; index++) {
          const left = index ? current[index - 1]! : 0,
            above = previous[index]!,
            upperLeft = index ? previous[index - 1]! : 0;
          let adjustment = 0;
          if (filter === 1) adjustment = left;
          if (filter === 2) adjustment = above;
          if (filter === 3) adjustment = Math.floor((left + above) / 2);
          if (filter === 4) {
            const predictor = left + above - upperLeft,
              dl = Math.abs(predictor - left),
              da = Math.abs(predictor - above),
              du = Math.abs(predictor - upperLeft);
            adjustment = dl <= da && dl <= du ? left : da <= du ? above : upperLeft;
          }
          current[index] = (current[index]! + adjustment) & 255;
        }
        for (let pixel = 0; pixel < layout.columns; pixel++) {
          const bit = pixel * depth,
            value = (current[Math.floor(bit / 8)]! >>> (8 - depth - (bit % 8))) & ((1 << depth) - 1);
          if (value >= paletteSize) invalid('PNG references an invalid palette entry');
        }
        previous = Buffer.from(current);
      }
      position += layout.rowBytes;
    }
  }
}

/** Worker entrypoint. Headers bound allocation before any full image decode. */
export function validateChecklistImageBytes(bytes: Buffer, contentType: string) {
  if (!bytes.length || bytes.length >= MAX_BYTES) invalid('Image must be under 50 MiB');
  const dimensions = imageDimensions(bytes, contentType);
  if (contentType === 'image/png') validatePng(bytes, dimensions.width, dimensions.height);
  else {
    const decoded = decode(bytes, {
      tolerantDecoding: false,
      maxResolutionInMP: 25,
      maxMemoryUsageInMB: 256,
      useTArray: true,
      formatAsRGBA: true,
    });
    if (
      decoded.width !== dimensions.width ||
      decoded.height !== dimensions.height ||
      decoded.data.length !== dimensions.width * dimensions.height * 4
    )
      invalid('Invalid decoded JPEG');
  }
  return dimensions;
}

let activeDecoders = 0;
const waitingDecoders: Array<() => void> = [];
async function acquireDecoder() {
  if (activeDecoders < 2) {
    activeDecoders++;
    return;
  }
  if (waitingDecoders.length >= 16) throw new ServiceUnavailableException('Image validation is busy; retry shortly');
  await new Promise<void>((resolve) => waitingDecoders.push(resolve));
}
function releaseDecoder() {
  const next = waitingDecoders.shift();
  if (next) next();
  else activeDecoders--;
}

/** Decode untrusted uploads outside the API event loop with bounded concurrency/time. */
export async function validateChecklistImage(
  bytes: Buffer,
  contentType: string,
): Promise<{ width: number; height: number }> {
  if (!bytes.length || bytes.length >= MAX_BYTES) invalid('Image must be under 50 MiB');
  imageDimensions(bytes, contentType);
  await acquireDecoder();
  try {
    const transferred = Uint8Array.from(bytes);
    return await new Promise<{ width: number; height: number }>((resolveResult, reject) => {
      const worker = new Worker(
        `const {parentPort,workerData}=require('node:worker_threads');try {const {validateChecklistImageBytes}=require(workerData.modulePath);parentPort.postMessage({ok:true,dimensions:validateChecklistImageBytes(Buffer.from(workerData.bytes),workerData.contentType)});} catch {parentPort.postMessage({ok:false});}`,
        {
          eval: true,
          workerData: { modulePath: __filename, bytes: transferred, contentType },
          transferList: [transferred.buffer],
          resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
        },
      );
      let settled = false;
      const finish = (dimensions?: { width: number; height: number }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // Keep the decoder slot until its worker has released its memory.
        void worker.terminate().finally(() => {
          if (dimensions) resolveResult(dimensions);
          else reject(new BadRequestException('Image bytes could not be decoded within the supported limits'));
        });
      };
      const timer = setTimeout(() => finish(), 10000);
      worker.once('message', (result) => finish(result.ok ? result.dimensions : undefined));
      worker.once('error', () => finish());
      worker.once('exit', () => finish());
    });
  } finally {
    releaseDecoder();
  }
}
