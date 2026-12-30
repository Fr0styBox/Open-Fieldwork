import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { encode } from 'jpeg-js';
import { validateExpensePdf, EXPENSE_PDF_LIMITS } from './expense-pdf-validation';

function rawPdf(objects: string[], trailer = '', duplicate?: string): Buffer {
  let body = '%PDF-1.7\n';
  const offsets = [0];
  objects.forEach((value, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${value}\nendobj\n`;
  });
  if (duplicate) body += duplicate;
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
function simple(extra = '', more: string[] = []) {
  return rawPdf([
    `<< /Type /Catalog /Pages 2 0 R ${extra} >>`,
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
    ...more,
  ]);
}
function stream(bytes: Buffer, extra = '') {
  return `<< /Length ${bytes.length} ${extra} >>\nstream\n${bytes.toString('latin1')}\nendstream`;
}
async function rejected(bytes: Buffer) {
  await assert.rejects(validateExpensePdf(bytes), (error) => (error as { status?: number }).status === 400);
}

test('receipt PDFs accept static text and compressed object streams without modifying source bytes', async () => {
  const doc = await PDFDocument.create();
  doc.addPage().drawText('Receipt: JavaScript is printed text, not executable content.');
  const bytes = Buffer.from(await doc.save());
  const before = Buffer.from(bytes);
  assert.deepEqual(await validateExpensePdf(bytes), { pageCount: 1 });
  assert.deepEqual(bytes, before);
  assert.deepEqual(await validateExpensePdf(simple()), { pageCount: 1 });
});

test('receipt PDF JPEG images are actually decoded and dimension checked', async () => {
  const jpeg = encode({ width: 2, height: 2, data: Buffer.alloc(16, 255) }, 80).data;
  const document = await PDFDocument.create();
  const image = await document.embedJpg(Uint8Array.from(jpeg));
  document.addPage().drawImage(image, { x: 10, y: 10, width: 40, height: 40 });
  assert.deepEqual(await validateExpensePdf(Buffer.from(await document.save())), { pageCount: 1 });
  const invalid = Buffer.from(jpeg);
  invalid[invalid.length - 1] = 0;
  await rejected(simple('', [stream(invalid, '/Type /XObject /Subtype /Image /Width 2 /Height 2 /Filter /DCTDecode')]));
  await rejected(
    simple('', [stream(Buffer.from(jpeg), '/Type /XObject /Subtype /Image /Width 3 /Height 2 /Filter /DCTDecode')]),
  );
});

test('receipt PDF rejects encryption, actions, attachments and forms using parsed names', async () => {
  const cases = [
    simple('/OpenAction << /S /JavaScript /JS (alert) >>'),
    simple('/Open#41ction 4 0 R', ['<< /S /JavaScript /JS (alert) >>']),
    simple('/#4fpenAction 4 0 R', ['<< /S /JavaScript /JS (alert) >>']),
    simple('/Names << /EmbeddedFiles << /Names [(x) 4 0 R] >> >>', [
      '<< /Type /Filespec /EF << /F 5 0 R >> >>',
      stream(Buffer.from('payload'), '/Type /EmbeddedFile'),
    ]),
    simple('/AcroForm << /XFA (data) >>'),
    rawPdf(
      [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
        '<< /Type /Page /Parent 2 0 R >>',
      ],
      '/Encrypt << /Filter /Standard >>',
    ),
  ];
  for (const bytes of cases) await rejected(bytes);
});

test('receipt PDF rejects active compressed objects and objects hidden by later redefinition', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.context.register(doc.context.obj({ S: PDFName.of('JavaScript'), JS: PDFString.of('not executed') }));
  await rejected(Buffer.from(await doc.save()));
  await rejected(
    rawPdf(
      [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
        '<< /Type /Page /Parent 2 0 R >>',
        '<< /S /JavaScript /JS (ignored by later object) >>',
      ],
      '',
      '4 0 obj\n<< /Safe (later) >>\nendobj\n',
    ),
  );
  await rejected(simple('/Names << /Dest 4 0 R /Dest null >>', ['(duplicate)']));
  await rejected(simple('/Names << /D#65st 4 0 R /Dest null >>', ['(escaped duplicate)']));
});

test('receipt PDF requires real framing, streams and object terminators', async () => {
  const valid = simple();
  await rejected(Buffer.from('not a PDF'));
  await rejected(valid.subarray(0, valid.length - 12));
  await rejected(Buffer.concat([valid, Buffer.from('trailing payload')]));
  await rejected(Buffer.from(valid.toString('latin1').replace('endobj', '      '), 'latin1'));
  await rejected(simple('', ['<< /Length 99 >>\nstream\na\nendstream']));
  await rejected(simple('', [stream(Buffer.from([120, 156, 1, 2]), '/Filter /FlateDecode')]));
  await rejected(
    simple('', [
      stream(Buffer.concat([deflateSync(Buffer.from('valid')), Buffer.from('junk')]), '/Filter /FlateDecode'),
    ]),
  );
});

test('receipt PDF cross references cannot select hidden objects inside opaque streams', async () => {
  const hidden =
    '5 0 obj\n<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (not executed) >> >>\nendobj';
  const bytes = simple('', [stream(Buffer.from(hidden)), '<< /Type /Catalog /Pages 2 0 R >>']);
  const text = bytes.toString('latin1');
  const visibleOffset = text.lastIndexOf('5 0 obj\n');
  const hiddenOffset = text.indexOf('5 0 obj\n');
  assert.notEqual(visibleOffset, hiddenOffset);
  const ambiguous = text
    .replace(`${String(visibleOffset).padStart(10, '0')} 00000 n`, `${String(hiddenOffset).padStart(10, '0')} 00000 n`)
    .replace('/Root 1 0 R', '/Root 5 0 R');
  await rejected(Buffer.from(ambiguous, 'latin1'));
  // Merely storing the same words in an inert stream does not execute them.
  assert.deepEqual(await validateExpensePdf(bytes), { pageCount: 1 });
});

test('receipt PDF bounds pages, nesting and unresolved references', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 201; i++) doc.addPage();
  await rejected(Buffer.from(await doc.save()));
  await rejected(rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [2 0 R] >>']));
  await rejected(simple('/Missing 999 0 R'));
  await rejected(simple(`/Deep ${'['.repeat(70)} null ${']'.repeat(70)}`));
  await rejected(
    rawPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 2 /Kids [3 0 R] >>',
      '<< /Type /Page /Parent 2 0 R >>',
    ]),
  );
});

test('receipt PDF rejects object and XRef stream amplification before parsing their payload', async () => {
  const bomb = deflateSync(Buffer.alloc(EXPENSE_PDF_LIMITS.decodedStreamBytes + 1, 32));
  await rejected(simple('', [stream(bomb, '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode')]));
  await rejected(
    simple('', [
      stream(deflateSync(Buffer.from('4 0 null')), '/Type /ObjStm /N 100000000 /First 4 /Filter /FlateDecode'),
    ]),
  );
  await rejected(simple('', [stream(Buffer.alloc(4), '/Type /XRef /Size 100000000 /W [1 2 1]')]));
  await rejected(simple('', [stream(Buffer.alloc(4), '/Type /XRef /Size 4 /W [100000000 2 1]')]));
});

test('receipt PDF enforces aggregate decoded budgets, external streams and supported filters', async () => {
  const block = deflateSync(Buffer.alloc(14 * 1024 * 1024));
  await rejected(
    simple(
      '',
      Array.from({ length: 5 }, () => stream(block, '/Filter /FlateDecode')),
    ),
  );
  await rejected(simple('', [stream(Buffer.from('data'), '/F (https://example.invalid/receipt)')]));
  await rejected(simple('', [stream(Buffer.from('data'), '/Filter /JBIG2Decode')]));
  await rejected(simple('', [stream(Buffer.from('data'), '/Filter [/FlateDecode /FlateDecode]')]));
});

test('receipt PDF supports concurrent bounded workers and leaves rendering parser unmodified', async () => {
  assert.deepEqual(await Promise.all(Array.from({ length: 3 }, () => validateExpensePdf(simple()))), [
    { pageCount: 1 },
    { pageCount: 1 },
    { pageCount: 1 },
  ]);
  // Parsing outside the validator retains ordinary pdf-lib behavior.
  const document = await PDFDocument.load(simple('/OpenAction << /S /JavaScript /JS (metadata only) >>'));
  assert.equal(document.getPageCount(), 1);
});
