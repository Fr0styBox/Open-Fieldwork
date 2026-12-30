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
const { questionsParam, reportCsvPath, shownQuestions, toggleQuestion } = load('checklist-report');
const plain = (value) => JSON.parse(JSON.stringify(value));
const columns = [{ fieldId: 'name' }, { fieldId: 'notes' }, { fieldId: 'photos' }];

test('Every question until the choice changes, then the chosen ones in the report order', () => {
  assert.deepEqual(plain(shownQuestions(columns, null)), columns);
  assert.equal(questionsParam(columns, null), undefined);
  const withoutNotes = toggleQuestion(columns, null, 'notes', false);
  assert.deepEqual(plain(withoutNotes), ['name', 'photos']);
  assert.deepEqual(plain(shownQuestions(columns, withoutNotes)), [{ fieldId: 'name' }, { fieldId: 'photos' }]);
  assert.equal(questionsParam(columns, withoutNotes), 'name,photos');
  assert.deepEqual(
    plain(toggleQuestion(columns, ['photos'], 'name', true)),
    ['name', 'photos'],
    'report order, not click order',
  );
  assert.equal(toggleQuestion(columns, withoutNotes, 'notes', true), null, 'all again is every question');
  assert.deepEqual(
    plain(toggleQuestion(columns, ['name'], 'name', false)),
    [],
    'no questions leaves the appointment columns',
  );
  assert.equal(questionsParam(columns, []), '');
});

test('The CSV path adds the chosen questions only when some are left out', () => {
  const query = 'templateId=t1&from=2040-01-01T00%3A00%3A00.000Z&to=2040-02-01T00%3A00%3A00.000Z';
  assert.equal(reportCsvPath(query, columns, null), `checklist-reports/csv?${query}`);
  assert.equal(
    reportCsvPath(query, columns, ['name', 'photos']),
    `checklist-reports/csv?${query}&columns=name%2Cphotos`,
  );
  assert.equal(reportCsvPath(query, columns, []), `checklist-reports/csv?${query}&columns=`);
});
