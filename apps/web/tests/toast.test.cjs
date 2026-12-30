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
    JSON,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const toast = load('toast');

test('a notice carried across navigation shows only within its lifetime', () => {
  const raw = toast.toastRecord('Quote #13 created from quote #12.', 1000);
  assert.equal(toast.storedToast(raw, 1000), 'Quote #13 created from quote #12.');
  assert.equal(toast.storedToast(raw, 1000 + toast.toastLifetimeMs - 1), 'Quote #13 created from quote #12.');
  assert.equal(toast.storedToast(raw, 1000 + toast.toastLifetimeMs), null, 'expired');
  assert.equal(toast.storedToast(raw, 999), null, 'from the future (clock change)');
  for (const bad of [null, '', 'not json', '{"message":5,"at":1}', '{"message":"x"}'])
    assert.equal(toast.storedToast(bad, 1000), null, String(bad));
});
