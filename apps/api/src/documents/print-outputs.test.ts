import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { AddressDoesNotFitError, labelSheets, mergePdfs, renderMailingLabels } from './print-outputs';

const info = { title: 'Labels', author: 'Synthetic Company', returnAddress: ['Synthetic Company', '1 Return Lane'] };
const address = (index: number) => [`Client ${index}`, `${index} Synthetic Road`, 'Pune 411001'];
const pages = async (buffer: Buffer) => (await PDFDocument.load(buffer)).getPages();

test('label sheets paginate at their published capacity and use the sheet page size', async () => {
  const letter = await pages(
    await renderMailingLabels(
      'AVERY_5160',
      Array.from({ length: 31 }, (_, index) => address(index)),
      info,
    ),
  );
  assert.equal(letter.length, 2, '30 labels per Letter sheet');
  assert.deepEqual(letter[0].getSize(), { width: 612, height: 792 });
  const a4 = await pages(
    await renderMailingLabels(
      'AVERY_7160',
      Array.from({ length: 21 }, (_, index) => address(index)),
      info,
    ),
  );
  assert.equal(a4.length, 1, '21 labels per A4 sheet');
  assert.equal(Math.round(a4[0].getSize().width), 595);
  assert.equal(labelSheets.AVERY_5160.columns * labelSheets.AVERY_5160.rows, 30);
});

test('envelopes print one address per #10 page and supported Indic scripts render', async () => {
  const buffer = await renderMailingLabels(
    'ENVELOPE_10',
    [address(1), ['क्लाइंट', 'चेन्नई'], ['வாடிக்கையாளர்', 'சென்னை']],
    info,
  );
  assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  const envelope = await pages(buffer);
  assert.equal(envelope.length, 3);
  assert.deepEqual(envelope[0].getSize(), { width: 684, height: 297 });
});

test('addresses are never truncated: an oversize label is rejected and an empty run has nothing to print', async () => {
  const long = Array.from({ length: 14 }, (_, index) => `Line ${index} of a very long synthetic billing address block`);
  await assert.rejects(() => renderMailingLabels('AVERY_5160', [long], info), AddressDoesNotFitError);
  assert.ok(
    (await renderMailingLabels('ENVELOPE_10', [long.slice(0, 8)], info)).length > 0,
    'The larger envelope area still fits',
  );
  await assert.rejects(() => renderMailingLabels('AVERY_5160', [], info), /No mailing addresses/);
});

test('merged invoice output keeps every source page in order', async () => {
  const one = await renderMailingLabels('ENVELOPE_10', [address(1)], info),
    two = await renderMailingLabels('ENVELOPE_10', [address(2), address(3)], info);
  const merged = await mergePdfs([one, two], 'Invoices for mailing');
  const document = await PDFDocument.load(merged);
  assert.equal(document.getPageCount(), 3);
  assert.equal(document.getTitle(), 'Invoices for mailing');
  await assert.rejects(() => mergePdfs([], 'Empty'), /No documents/);
});
