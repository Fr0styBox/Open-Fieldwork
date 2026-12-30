import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { Worker, isMainThread } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFCatalog,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFPageLeaf,
  PDFPageTree,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib';
import PDFObjectParser from 'pdf-lib/cjs/core/parser/PDFObjectParser';
import PDFParser from 'pdf-lib/cjs/core/parser/PDFParser';
import ByteStream from 'pdf-lib/cjs/core/parser/ByteStream';
import PDFObjectStreamParser from 'pdf-lib/cjs/core/parser/PDFObjectStreamParser';
import PDFCrossRefSection from 'pdf-lib/cjs/core/document/PDFCrossRefSection';
import { Keywords } from 'pdf-lib/cjs/core/syntax/Keywords';
import { validateChecklistImageBytes } from '../checklists/checklist-images';

// This strict receipt subset depends on the pinned pdf-lib 1.17.1 parser shape.
// Hooks exist only in a disposable worker, never in the API or document renderer.
export const EXPENSE_PDF_LIMITS = Object.freeze({
  inputBytes: 20 * 1024 * 1024,
  pages: 200,
  objects: 10000,
  nodes: 100000,
  depth: 64,
  decodedStreamBytes: 16 * 1024 * 1024,
  totalDecodedBytes: 64 * 1024 * 1024,
  imagePixels: 25000000,
  workers: 2,
  waiting: 16,
  timeoutMs: 10000,
});
const L = EXPENSE_PDF_LIMITS;
const forbidden = new Set([
  'Encrypt',
  'A',
  'AA',
  'OpenAction',
  'AcroForm',
  'XFA',
  'JS',
  'JavaScript',
  'Action',
  'Launch',
  'URI',
  'SubmitForm',
  'ImportData',
  'GoTo',
  'GoToR',
  'GoToE',
  'Rendition',
  'Named',
  'Hide',
  'ResetForm',
  'SetOCGState',
  'GoTo3DView',
  'Trans',
  'Thread',
  'EmbeddedFiles',
  'EmbeddedFile',
  'Filespec',
  'EF',
  'AF',
  'Collection',
  'RichMedia',
  'RichMediaContent',
  'Movie',
  'Sound',
  'Screen',
  '3D',
]);
function fail(message = 'Unsupported or malformed PDF receipt'): never {
  throw new Error(message);
}
function name(value: PDFObject | undefined): string | undefined {
  return value instanceof PDFName ? value.decodeText() : undefined;
}
function integer(value: PDFObject | undefined, min: number, max: number): number {
  if (!(value instanceof PDFNumber)) fail();
  const n = value.asNumber();
  if (!Number.isSafeInteger(n) || n < min || n > max) fail();
  return n;
}
function framing(bytes: Buffer): number {
  if (!bytes.length || bytes.length > L.inputBytes) fail('PDF must be at most 20 MiB');
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.toString('latin1', 0, 16))) fail();
  const tail = bytes.toString('latin1', Math.max(0, bytes.length - 1024));
  const end = /startxref[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]+%%EOF[\x00\t\n\f\r ]*$/.exec(tail);
  if (!end) fail('PDF end marker missing');
  const offset = Number(end[1]);
  if (!Number.isSafeInteger(offset) || offset < 8 || offset >= bytes.length) fail();
  const start = bytes.toString('latin1', offset, offset + 40);
  if (!/^(?:xref\s|\d+\s+\d+\s+obj\b)/.test(start)) fail('Invalid PDF cross-reference pointer');
  return offset;
}

type ParserSurface = {
  bytes: ByteStream;
  context: PDFContext;
  parseObject(): PDFObject;
  parseName(): PDFName;
  parseDict(): PDFDict;
  skipWhitespaceAndComments(): void;
  matchKeyword(keyword: number[]): boolean;
};

/** Worker entrypoint, intentionally unavailable in the main API process. */
export async function validateExpensePdfBytes(bytes: Buffer): Promise<{ pageCount: number }> {
  if (isMainThread) fail('PDF parser must run in its bounded worker');
  const finalXrefOffset = framing(bytes);
  let parsedNodes = 0,
    parsedDepth = 0,
    assignments = 0,
    decodedTotal = 0,
    imagePixels = 0;
  const allObjects = new Set<PDFObject>();
  const decoded = new WeakMap<PDFRawStream, Uint8Array>();
  const xrefOffsets = new Set<number>();
  const physicalObjects = new Map<number, PDFRef>();
  const streamRefs = new WeakMap<PDFRawStream, PDFRef>();
  const compressedObjects = new Map<number, number[]>();
  const xrefs: Array<{ number: number; generation: number; offset: number; compressed: boolean }> = [];
  let currentHeaderOffset = -1;
  let currentHeaderRef: PDFRef;

  function addXref(number: number, generation: number, offset: number, compressed = false) {
    if (xrefs.length >= L.objects * 2 || !Number.isSafeInteger(offset) || offset < 0 || number > L.objects)
      fail('PDF cross-reference budget exceeded');
    xrefs.push({ number, generation, offset, compressed });
  }

  function decodeStream(stream: PDFRawStream): Uint8Array {
    const cached = decoded.get(stream);
    if (cached) return cached;
    const dict = stream.dict;
    if (dict.has(PDFName.of('F')) || dict.has(PDFName.of('FFilter')) || dict.has(PDFName.of('FDecodeParms')))
      fail('External PDF streams are unsupported');
    if (integer(dict.get(PDFName.of('Length')), 0, L.inputBytes) !== stream.contents.length)
      fail('PDF stream length mismatch');
    let filter = dict.get(PDFName.of('Filter'));
    if (filter instanceof PDFArray) {
      if (filter.size() !== 1) fail('PDF filter chains are unsupported');
      filter = filter.get(0);
    }
    const filterName = name(filter);
    if (filter && !filterName) fail('Indirect PDF filters are unsupported');
    const raw = Buffer.from(stream.contents.buffer, stream.contents.byteOffset, stream.contents.byteLength);
    let data: Uint8Array;
    if (filterName === 'DCTDecode') {
      if (name(dict.get(PDFName.of('Subtype'))) !== 'Image') fail();
      const width = integer(dict.get(PDFName.of('Width')), 1, 10000);
      const height = integer(dict.get(PDFName.of('Height')), 1, 10000);
      imagePixels += width * height;
      if (imagePixels > L.imagePixels) fail('PDF image pixel budget exceeded');
      const actual = validateChecklistImageBytes(raw, 'image/jpeg');
      if (actual.width !== width || actual.height !== height) fail('PDF JPEG dimensions mismatch');
      data = raw;
    } else if (!filter || filterName === 'FlateDecode') {
      const remaining = Math.min(L.decodedStreamBytes, L.totalDecodedBytes - decodedTotal);
      if (remaining <= 0) fail('PDF decoded byte budget exceeded');
      if (!filter) data = raw;
      else {
        const result = inflateSync(raw, { maxOutputLength: remaining, info: true }) as unknown as {
          buffer: Buffer;
          engine: { bytesWritten: number };
        };
        if (result.engine.bytesWritten !== raw.length) fail('Trailing PDF compressed stream bytes');
        data = result.buffer;
      }
      if (data.length > remaining) fail('PDF decoded byte budget exceeded');
      if (name(dict.get(PDFName.of('Subtype'))) === 'Image') {
        imagePixels +=
          integer(dict.get(PDFName.of('Width')), 1, 10000) * integer(dict.get(PDFName.of('Height')), 1, 10000);
        if (imagePixels > L.imagePixels) fail('PDF image pixel budget exceeded');
      }
    } else fail('Unsupported PDF stream filter');
    decodedTotal += data.length;
    if (decodedTotal > L.totalDecodedBytes) fail('PDF decoded byte budget exceeded');
    decoded.set(stream, data);
    return data;
  }

  function inspectStream(stream: PDFRawStream) {
    const type = name(stream.dict.get(PDFName.of('Type')));
    if (type === 'ObjStm') {
      integer(stream.dict.get(PDFName.of('N')), 1, L.objects);
      const first = integer(stream.dict.get(PDFName.of('First')), 0, L.decodedStreamBytes);
      if (first > decodeStream(stream).length) fail();
    } else if (type === 'XRef') {
      xrefOffsets.add(currentHeaderOffset);
      integer(stream.dict.get(PDFName.of('Size')), 1, L.objects + 1);
      const index = stream.dict.get(PDFName.of('Index'));
      let entries = 0;
      if (index) {
        if (!(index instanceof PDFArray) || index.size() % 2 || index.size() > L.objects * 2) fail();
        for (let i = 0; i < index.size(); i += 2) {
          integer(index.get(i), 0, L.objects);
          entries += integer(index.get(i + 1), 0, L.objects + 1);
        }
      } else entries = integer(stream.dict.get(PDFName.of('Size')), 1, L.objects + 1);
      if (entries > L.objects + 1) fail();
      const widths = stream.dict.get(PDFName.of('W'));
      if (!(widths instanceof PDFArray) || widths.size() !== 3) fail();
      const fieldWidths = [integer(widths.get(0), 0, 1), integer(widths.get(1), 0, 4), integer(widths.get(2), 0, 4)];
      const rowSize = fieldWidths.reduce((a, b) => a + b, 0),
        decodedRows = decodeStream(stream);
      if (!rowSize || decodedRows.length !== rowSize * entries) fail('Invalid PDF cross-reference stream');
      const ranges: Array<[number, number]> =
        index instanceof PDFArray
          ? Array.from({ length: index.size() / 2 }, (_, i) => [
              integer(index.get(i * 2), 0, L.objects),
              integer(index.get(i * 2 + 1), 0, L.objects + 1),
            ])
          : [[0, entries]];
      let position = 0;
      for (const [start, count] of ranges)
        for (let i = 0; i < count; i++) {
          const fields = fieldWidths.map((width) => {
            let value = 0;
            for (let j = 0; j < width; j++) value = value * 256 + decodedRows[position++]!;
            return value;
          });
          const kind = fieldWidths[0] ? fields[0]! : 1;
          if (kind > 2) fail('Invalid PDF cross-reference entry');
          if (kind !== 0) addXref(start + i, fields[2]!, fields[1]!, kind === 2);
        }
    } else decodeStream(stream);
  }

  const surface = PDFObjectParser.prototype as unknown as ParserSurface & { findEndOfStreamFallback(): never };
  const originalObject = surface.parseObject;
  surface.parseObject = function () {
    if (++parsedNodes > L.nodes || ++parsedDepth > L.depth) fail('PDF parse budget exceeded');
    const topLevel = parsedDepth === 1 && this instanceof PDFParser;
    const headerOffset = currentHeaderOffset,
      headerRef = currentHeaderRef;
    try {
      const object = originalObject.call(this);
      allObjects.add(object);
      if (topLevel) {
        physicalObjects.set(headerOffset, headerRef);
        if (object instanceof PDFRawStream) streamRefs.set(object, headerRef);
      }
      if (object instanceof PDFRawStream) inspectStream(object);
      return object;
    } finally {
      parsedDepth--;
    }
  };
  // Canonicalize both uppercase and lowercase PDF name escapes before policy checks.
  surface.parseName = function () {
    this.bytes.assertNext(47);
    let raw = '';
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if ([0, 9, 10, 12, 13, 32, 40, 41, 60, 62, 91, 93, 123, 125, 47, 37].includes(byte)) break;
      if (raw.length >= 256) fail('PDF name limit exceeded');
      raw += String.fromCharCode(this.bytes.next());
    }
    if (/#(?![a-fA-F0-9]{2})/.test(raw)) fail('Invalid PDF name escape');
    const value = PDFName.of(raw.replace(/#[a-fA-F0-9]{2}/g, (code) => code.toUpperCase()));
    if (forbidden.has(value.decodeText())) fail('Interactive or embedded PDF content is unsupported');
    return value;
  };
  surface.parseDict = function () {
    this.bytes.assertNext(60);
    this.bytes.assertNext(60);
    const map = new Map<PDFName, PDFObject>();
    this.skipWhitespaceAndComments();
    while (this.bytes.peek() !== 62) {
      if (this.bytes.done() || map.size >= L.nodes) fail();
      const key = this.parseName();
      if (map.has(key)) fail('Duplicate PDF dictionary keys are unsupported');
      map.set(key, this.parseObject());
      this.skipWhitespaceAndComments();
    }
    this.bytes.assertNext(62);
    this.bytes.assertNext(62);
    const type = name(map.get(PDFName.of('Type')));
    const factory =
      type === 'Catalog' ? PDFCatalog : type === 'Pages' ? PDFPageTree : type === 'Page' ? PDFPageLeaf : PDFDict;
    const result = factory.fromMapWithContext(map, this.context);
    allObjects.add(result);
    return result;
  };
  surface.findEndOfStreamFallback = () => fail('Direct accurate PDF stream lengths are required');
  ByteStream.fromPDFRawStream = (stream) => ByteStream.of(decodeStream(stream));
  // Validate tables against actual parsed headers, so an xref cannot point into
  // otherwise opaque content-stream bytes that the sequential parser skips.
  const originalXrefEntry = PDFCrossRefSection.prototype.addEntry;
  PDFCrossRefSection.prototype.addEntry = function (ref, offset) {
    addXref(ref.objectNumber, ref.generationNumber, offset);
    return originalXrefEntry.call(this, ref, offset);
  };
  const originalForStream = PDFObjectStreamParser.forStream;
  PDFObjectStreamParser.forStream = (stream, shouldWait) => {
    const instance = originalForStream(stream, shouldWait);
    const ref = streamRefs.get(stream);
    if (!ref) fail('Object streams must be indirect');
    const internal = instance as unknown as ParserSurface & {
      firstOffset: number;
      parseOffsetsAndObjectNumbers(): Array<{ objectNumber: number; offset: number }>;
    };
    const originalOffsets = internal.parseOffsetsAndObjectNumbers;
    internal.parseOffsetsAndObjectNumbers = function () {
      const offsets = originalOffsets.call(this);
      if (this.bytes.offset() > this.firstOffset) fail('Invalid PDF object-stream header');
      const decodedLength = decodeStream(stream).length;
      const seen = new Set<number>();
      let previous = -1;
      for (const entry of offsets) {
        if (
          !Number.isSafeInteger(entry.objectNumber) ||
          entry.objectNumber < 1 ||
          entry.objectNumber > L.objects ||
          seen.has(entry.objectNumber) ||
          !Number.isSafeInteger(entry.offset) ||
          entry.offset <= previous ||
          this.firstOffset + entry.offset >= decodedLength
        )
          fail('Invalid PDF object-stream offsets');
        seen.add(entry.objectNumber);
        previous = entry.offset;
      }
      compressedObjects.set(
        ref.objectNumber,
        offsets.map((entry) => entry.objectNumber),
      );
      return offsets;
    };
    return instance;
  };
  const originalAssign = PDFContext.prototype.assign;
  PDFContext.prototype.assign = function (ref, object) {
    if (
      ++assignments > L.objects ||
      ref.objectNumber < 1 ||
      ref.objectNumber > L.objects ||
      ref.generationNumber > 65535
    )
      fail('PDF object budget exceeded');
    allObjects.add(object);
    return originalAssign.call(this, ref, object);
  };
  const parser = PDFParser.prototype as unknown as ParserSurface & {
    parseIndirectObjectHeader(): PDFRef;
    maybeRecoverRoot(): void;
    skipJibberish(): void;
  };
  const originalHeader = parser.parseIndirectObjectHeader;
  parser.parseIndirectObjectHeader = function () {
    this.skipWhitespaceAndComments();
    currentHeaderOffset = this.bytes.offset();
    currentHeaderRef = originalHeader.call(this);
    return currentHeaderRef;
  };
  const originalMatch = parser.matchKeyword;
  parser.matchKeyword = function (keyword) {
    const matched = originalMatch.call(this, keyword);
    if (keyword === Keywords.endobj && !matched) fail('PDF object terminator missing');
    return matched;
  };
  parser.maybeRecoverRoot = function () {
    const root = this.context.lookup(this.context.trailerInfo.Root);
    if (!(root instanceof PDFDict) || name(root.get(PDFName.of('Type'))) !== 'Catalog') fail('PDF root is invalid');
  };
  // Reject the parser's permissive recovery over otherwise unparsed bytes.
  const originalSkip = parser.skipJibberish;
  parser.skipJibberish = function () {
    this.skipWhitespaceAndComments();
    const before = this.bytes.offset();
    originalSkip.call(this);
    if (this.bytes.offset() !== before) fail('Unparsed PDF bytes');
  };

  const document = await PDFDocument.load(bytes, {
    throwOnInvalidObject: true,
    ignoreEncryption: false,
    updateMetadata: false,
  });
  if (document.isEncrypted || document.context.trailerInfo.Encrypt) fail('Encrypted PDFs are unsupported');
  if (bytes.toString('latin1', finalXrefOffset, finalXrefOffset + 4) !== 'xref' && !xrefOffsets.has(finalXrefOffset))
    fail('PDF cross-reference target is invalid');
  const context = document.context;
  for (const entry of xrefs) {
    if (entry.compressed) {
      if (compressedObjects.get(entry.offset)?.[entry.generation] !== entry.number)
        fail('PDF compressed cross-reference mismatch');
    } else {
      const target = physicalObjects.get(entry.offset);
      if (!target || target.objectNumber !== entry.number || target.generationNumber !== entry.generation)
        fail('PDF cross-reference offset mismatch');
    }
  }
  if (
    [...allObjects].filter((object) => object instanceof PDFDict && name(object.get(PDFName.of('Type'))) === 'Page')
      .length > L.pages
  )
    fail('PDF page limit exceeded');
  const visited = new Set<PDFObject>();
  function inspect(object: PDFObject | undefined, depth = 0): void {
    if (!object || depth > L.depth) fail('PDF graph depth exceeded');
    if (visited.has(object)) return;
    visited.add(object);
    if (visited.size > L.nodes) fail('PDF graph budget exceeded');
    if (object instanceof PDFRef) {
      inspect(context.lookup(object), depth + 1);
      return;
    }
    if (object instanceof PDFDict)
      for (const [key, value] of object.entries()) {
        inspect(key, depth + 1);
        inspect(value, depth + 1);
      }
    else if (object instanceof PDFArray) for (let i = 0; i < object.size(); i++) inspect(object.get(i), depth + 1);
    else if (object instanceof PDFRawStream) inspect(object.dict, depth + 1);
    else if (object instanceof PDFNumber && !Number.isFinite(object.asNumber())) fail();
  }
  for (const object of allObjects) inspect(object);
  const pagesSeen = new Set<PDFDict>();
  function pages(value: PDFObject | undefined, depth = 0): number {
    const object = context.lookup(value);
    if (!(object instanceof PDFDict) || depth > L.depth || pagesSeen.has(object)) fail('Invalid PDF page tree');
    pagesSeen.add(object);
    const type = name(object.get(PDFName.of('Type')));
    if (type === 'Page') return 1;
    if (type !== 'Pages') fail('Invalid PDF page type');
    const kids = context.lookup(object.get(PDFName.of('Kids')));
    if (!(kids instanceof PDFArray) || kids.size() > L.pages) fail('PDF page limit exceeded');
    let count = 0;
    for (let i = 0; i < kids.size(); i++) {
      count += pages(kids.get(i), depth + 1);
      if (count > L.pages) fail('PDF page limit exceeded');
    }
    if (integer(object.get(PDFName.of('Count')), 0, L.pages) !== count) fail('PDF page count mismatch');
    return count;
  }
  const pageCount = pages(document.catalog.get(PDFName.of('Pages')));
  if (!pageCount) fail('Empty PDF receipt');
  return { pageCount };
}

let active = 0;
const waiting: Array<() => void> = [];
async function acquire() {
  if (active < L.workers) {
    active++;
    return;
  }
  if (waiting.length >= L.waiting) throw new ServiceUnavailableException('PDF validation is busy; retry shortly');
  await new Promise<void>((resolve) => waiting.push(resolve));
}
function release() {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

/** Structural receipt policy, not malware scanning or a rendering guarantee. */
export async function validateExpensePdf(bytes: Buffer): Promise<{ pageCount: number }> {
  try {
    framing(bytes);
  } catch {
    throw new BadRequestException('PDF receipt is malformed or exceeds the supported limits');
  }
  await acquire();
  try {
    const transferred = Uint8Array.from(bytes);
    return await new Promise((resolve, reject) => {
      const worker = new Worker(
        `const {parentPort,workerData}=require('node:worker_threads');if(workerData.loader)require(workerData.loader);(async()=>{try{const {validateExpensePdfBytes}=require(workerData.modulePath);parentPort.postMessage({ok:true,result:await validateExpensePdfBytes(Buffer.from(workerData.bytes))});}catch{parentPort.postMessage({ok:false});}})();`,
        {
          eval: true,
          workerData: {
            modulePath: __filename,
            bytes: transferred,
            loader: __filename.endsWith('.ts') ? require.resolve('tsx/cjs') : undefined,
          },
          transferList: [transferred.buffer],
          resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
          stdout: true,
          stderr: true,
        },
      );
      // Drain diagnostics without retaining or exposing untrusted parser output.
      worker.stdout.resume();
      worker.stderr.resume();
      let settled = false;
      const finish = (result?: { pageCount: number }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker
          .terminate()
          .finally(() =>
            result
              ? resolve(result)
              : reject(new BadRequestException('PDF receipt is malformed, unsupported, or exceeds validation limits')),
          );
      };
      const timer = setTimeout(() => finish(), L.timeoutMs);
      worker.once('message', (message) => finish(message.ok ? message.result : undefined));
      worker.once('error', () => finish());
      worker.once('exit', () => finish());
    });
  } finally {
    release();
  }
}
