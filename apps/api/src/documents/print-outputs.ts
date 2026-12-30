import PDFDocument from 'pdfkit';
import { PDFDocument as PdfLibDocument } from 'pdf-lib';
import { documentTextRuns, normalizeDocumentText, registerDocumentFonts } from './pdf-renderer';

/**
 * Printable batch-delivery outputs: mailing labels and one merged invoice PDF. Label geometry follows the public
 * sheet specifications in points (1/72 inch); addresses are never truncated.
 */
export type LabelSheet = {
  page: [number, number];
  columns: number;
  rows: number;
  width: number;
  height: number;
  left: number;
  top: number;
  columnPitch: number;
  rowPitch: number;
  size: number;
};
export const labelSheets: Record<'AVERY_5160' | 'AVERY_7160', LabelSheet> = {
  // US Letter, 3 x 10 labels of 2 5/8 x 1 in.
  AVERY_5160: {
    page: [612, 792],
    columns: 3,
    rows: 10,
    width: 189,
    height: 72,
    left: 13.5,
    top: 36,
    columnPitch: 198,
    rowPitch: 72,
    size: 9.5,
  },
  // A4, 3 x 7 labels of 63.5 x 38.1 mm.
  AVERY_7160: {
    page: [595.28, 841.89],
    columns: 3,
    rows: 7,
    width: 180,
    height: 108,
    left: 20.41,
    top: 42.94,
    columnPitch: 187.09,
    rowPitch: 108,
    size: 10,
  },
};
const ENVELOPE: { page: [number, number]; returnBox: Box; addressBox: Box } = {
  page: [684, 297],
  returnBox: { x: 30, y: 26, width: 260, height: 70, size: 8.5 },
  addressBox: { x: 300, y: 118, width: 350, height: 150, size: 12 },
};
type Box = { x: number; y: number; width: number; height: number; size: number };
const MIN_SIZE = 6,
  LEADING = 1.2;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

export class AddressDoesNotFitError extends Error {}

function measure(pdf: PDFKit.PDFDocument, text: string, size: number) {
  return documentTextRuns(text).reduce(
    (width, run) => width + pdf.font(run.font).fontSize(size).widthOfString(run.text),
    0,
  );
}
function wrap(pdf: PDFKit.PDFDocument, lines: string[], width: number, size: number) {
  const out: string[] = [];
  for (const line of lines) {
    let current = '';
    for (const word of normalizeDocumentText(line).split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (measure(pdf, next, size) <= width) {
        current = next;
        continue;
      }
      if (current) {
        out.push(current);
        current = '';
      }
      for (const { segment } of graphemes.segment(word)) {
        if (current && measure(pdf, current + segment, size) > width) {
          out.push(current);
          current = '';
        }
        current += segment;
      }
    }
    if (current) out.push(current);
  }
  return out;
}
/** Largest font size (down to 6pt) at which every line fits the box; otherwise the address is rejected, never cut. */
function layout(pdf: PDFKit.PDFDocument, lines: string[], box: Box) {
  for (let size = box.size; size >= MIN_SIZE; size -= 0.5) {
    const wrapped = wrap(pdf, lines, box.width, size);
    if (wrapped.length * size * LEADING <= box.height) return { size, lines: wrapped };
  }
  throw new AddressDoesNotFitError(
    'A billing address does not fit on the selected label; shorten it or choose envelopes',
  );
}
function draw(pdf: PDFKit.PDFDocument, lines: string[], box: Box) {
  const fitted = layout(pdf, lines, box);
  fitted.lines.forEach((line, index) => {
    let x = box.x;
    for (const run of documentTextRuns(line)) {
      pdf
        .font(run.font)
        .fontSize(fitted.size)
        .fillColor('#111111')
        .text(run.text, x, box.y + index * fitted.size * LEADING, { lineBreak: false });
      x += pdf.widthOfString(run.text);
    }
  });
}
function finish(pdf: PDFKit.PDFDocument, render: () => void) {
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  try {
    render();
    pdf.end();
  } catch (error) {
    pdf.destroy();
    throw error;
  }
  return done;
}

/** One label (or envelope) per address, in the given order. Envelopes also print the company return address. */
export async function renderMailingLabels(
  format: 'AVERY_5160' | 'AVERY_7160' | 'ENVELOPE_10',
  addresses: string[][],
  info: { title: string; author: string; returnAddress: string[] },
) {
  if (!addresses.length) throw new Error('No mailing addresses to print');
  const pdf = new PDFDocument({
    autoFirstPage: false,
    margin: 0,
    info: { Title: info.title, Author: info.author, Creator: 'Open Fieldwork' },
  });
  registerDocumentFonts(pdf);
  return finish(pdf, () => {
    if (format === 'ENVELOPE_10') {
      for (const address of addresses) {
        pdf.addPage({ size: ENVELOPE.page, margin: 0 });
        if (info.returnAddress.length) draw(pdf, info.returnAddress, ENVELOPE.returnBox);
        draw(pdf, address, ENVELOPE.addressBox);
      }
      return;
    }
    const sheet = labelSheets[format],
      perPage = sheet.columns * sheet.rows,
      pad = { x: 9, y: 6 };
    addresses.forEach((address, index) => {
      if (index % perPage === 0) pdf.addPage({ size: sheet.page, margin: 0 });
      const slot = index % perPage,
        column = slot % sheet.columns,
        row = Math.floor(slot / sheet.columns);
      draw(pdf, address, {
        x: sheet.left + column * sheet.columnPitch + pad.x,
        y: sheet.top + row * sheet.rowPitch + pad.y,
        width: sheet.width - 2 * pad.x,
        height: sheet.height - 2 * pad.y,
        size: sheet.size,
      });
    });
  });
}

/** Concatenate already rendered PDFs page by page, preserving their order. */
export async function mergePdfs(buffers: Buffer[], title: string) {
  if (!buffers.length) throw new Error('No documents to merge');
  const merged = await PdfLibDocument.create();
  merged.setTitle(title);
  merged.setCreator('Open Fieldwork');
  merged.setProducer('Open Fieldwork');
  for (const buffer of buffers) {
    const source = await PdfLibDocument.load(buffer);
    for (const page of await merged.copyPages(source, source.getPageIndices())) merged.addPage(page);
  }
  return Buffer.from(await merged.save());
}
