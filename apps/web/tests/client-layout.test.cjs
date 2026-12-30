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
const layout = load('client-layout');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Customize view: the client page order, cleaned, moved and reset', () => {
  const standard = ['billing', 'properties', 'contacts', 'notes', 'schedule', 'treatments', 'customFields', 'work'];
  assert.deepEqual([plain(layout.clientLayout(null)), plain(layout.clientLayout('nonsense'))], [standard, standard]);
  assert.deepEqual(
    plain(layout.clientLayout(['work', 'notes', 'work', 'secret', 42])),
    ['work', 'notes', 'billing', 'properties', 'contacts', 'schedule', 'treatments', 'customFields'],
    'saved first, repeats and unknowns dropped, the rest added',
  );
  assert.deepEqual(plain(layout.moveSection(standard, 'notes', -1)), [
    'billing',
    'properties',
    'notes',
    'contacts',
    'schedule',
    'treatments',
    'customFields',
    'work',
  ]);
  assert.deepEqual(
    [plain(layout.moveSection(standard, 'billing', -1)), plain(layout.moveSection(standard, 'work', 1))],
    [standard, standard],
    'the ends stay',
  );
  assert.deepEqual(
    [layout.isDefaultLayout(standard), layout.isDefaultLayout(layout.moveSection(standard, 'work', -1))],
    [true, false],
  );
  assert.equal(layout.clientLayoutKey('u1'), 'open-fieldwork.clientLayout.u1');
});
