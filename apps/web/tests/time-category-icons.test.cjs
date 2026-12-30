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
const { activityHint, categoryIcons, isCategoryIcon } = load('time-category-icons');

// Categories and breaks.
test('the icon set matches the API list and each has a label', () => {
  const api = fs
    .readFileSync(path.join(__dirname, '../../api/src/time/time-category-details.ts'), 'utf8')
    .match(/CATEGORY_ICONS = \[([^\]]+)\]/)[1]
    .match(/["']([a-z]+)["']/g)
    .map((value) => value.slice(1, -1));
  // Values made in another VM context compare by structure, not prototype.
  assert.deepEqual(JSON.parse(JSON.stringify(categoryIcons.map(([key]) => key))), api);
  assert.ok(categoryIcons.every(([, label]) => label.length > 0));
  assert.equal(isCategoryIcon('wrench'), true);
  assert.equal(isCategoryIcon('rocket'), false);
});

test('the activity hint leads with the description and keeps the pay note', () => {
  assert.equal(
    activityHint({ payable: true, description: 'Servicing mowers' }),
    'Servicing mowers · This activity contributes to payable time.',
  );
  assert.equal(activityHint({ payable: false }), 'Unpaid activity. This time is excluded from payable totals.');
  assert.equal(activityHint(undefined), 'This activity contributes to payable time.');
});
