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
    Math,
    Number,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const signatures = load('job-signatures');

test('A drawn or PNG signature of at most 1 MiB is accepted', () => {
  assert.equal(signatures.signatureFileProblem({ type: 'image/png', size: 4096 }), null);
  assert.equal(
    signatures.signatureFileProblem({ type: 'image/jpeg', size: 4096 }),
    'Use a drawn signature or a PNG image.',
  );
  assert.equal(
    signatures.signatureFileProblem({ type: 'image/png', size: 1024 * 1024 + 1 }),
    'The signature image must be at most 1 MiB.',
  );
  assert.equal(signatures.signatureFileProblem({ type: 'image/png', size: 0 }), 'The signature image is empty.');
  assert.equal(signatures.MAX_SIGNATURE_BYTES, 1024 * 1024);
});
