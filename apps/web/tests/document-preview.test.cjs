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
    FormData,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const preview = load('document-preview'),
  branding = load('branding');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The request names the sample and only the unsaved settings given', () => {
  assert.deepEqual(['quotes', 'invoices', 'jobs'].map(preview.previewKindForTab), ['QUOTE', 'INVOICE', 'JOB']);
  assert.deepEqual(plain(preview.previewRequest('INVOICE')), { kind: 'INVOICE' });
  assert.deepEqual(plain(preview.previewRequest('QUOTE', { documents: { quoteAsEstimate: true }, branding: null })), {
    kind: 'QUOTE',
    documents: { quoteAsEstimate: true },
  });
  assert.equal(preview.previewTitle('JOB'), 'Sample job PDF');
});

test('The Branding form reads the same for saving and previewing; a bad color is reported', () => {
  const data = new FormData();
  for (const [key, value] of [
    ['brandColor', '2f6b4f'],
    ['accentColor', ''],
    ['documentHeaderColor', '#aa0000'],
    ['logoSize', 'LARGE'],
    ['documentHeaderLayout', 'COMPACT'],
    ['documentHeaderStyle', 'MODERN'],
    ['documentFooterSize', 'MEDIUM'],
    ['pdfShowCompanyPhone', 'on'],
  ])
    data.append(key, value);
  const body = plain(branding.brandingFormPayload(data));
  assert.deepEqual(
    [
      body.brandColor,
      body.accentColor,
      body.documentHeaderColor,
      body.logoSize,
      body.documentHeaderLayout,
      body.documentHeaderStyle,
      body.documentFooterSize,
      body.pdfShowCompanyPhone,
      body.pdfShowCompanyEmail,
    ],
    ['#2F6B4F', null, '#AA0000', 'LARGE', 'COMPACT', 'MODERN', 'MEDIUM', true, false],
  );
  data.set('brandColor', 'green');
  assert.throws(() => branding.brandingFormPayload(data), /The main brand color must be a six-digit HEX code/);
});
