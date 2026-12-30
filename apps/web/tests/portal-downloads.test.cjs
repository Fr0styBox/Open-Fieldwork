const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
function load(name) {
  const source = fs.readFileSync(path.join(__dirname, `../lib/${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const downloads = load('portal-downloads');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Portal and staff-preview downloads', () => {
  assert.deepEqual(plain(downloads.portalDownload({ kind: 'quote', id: 'q1', number: 12 }, false)), {
    path: 'portal/quotes/q1/pdf',
    fileName: 'quote-12.pdf',
  });
  assert.deepEqual(plain(downloads.portalDownload({ kind: 'invoice', id: 'i 1', number: 7 }, false)), {
    path: 'portal/invoices/i%201/pdf',
    fileName: 'invoice-7.pdf',
  });
  assert.deepEqual(plain(downloads.portalDownload({ kind: 'receipt', id: 'p1', number: 7 }, false)), {
    path: 'portal/payments/p1/receipt',
    fileName: 'receipt-invoice-7.pdf',
  });
  assert.deepEqual(
    plain(downloads.portalDownload({ kind: 'receipt', id: 'p1', number: 7 }, true)),
    { path: 'payments/p1/receipt', fileName: 'receipt-invoice-7.pdf' },
    'a staff preview uses the staff download',
  );
  assert.equal(downloads.paymentMethodLabels.BANK_TRANSFER, 'Bank transfer');
});
