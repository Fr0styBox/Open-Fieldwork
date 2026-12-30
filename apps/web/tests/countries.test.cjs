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
    Intl,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const countries = load('countries');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The country list and its currencies', () => {
  const options = countries.countryOptions('en');
  assert.deepEqual(plain(options.leading.map((option) => option.code)), ['AU', 'CA', 'GB', 'US']);
  assert.deepEqual(plain([options.leading[0].name, options.leading[0].currency]), ['Australia', 'AUD']);
  assert.equal(options.leading.length + options.rest.length, 243);
  assert.ok(
    !options.rest.some((option) => ['AU', 'CA', 'GB', 'US'].includes(option.code)),
    'the leading four are not repeated',
  );
  const names = options.rest.map((option) => option.name);
  assert.deepEqual(plain(names), plain([...names].sort((a, b) => a.localeCompare(b))), 'the rest by name');
  assert.deepEqual(plain([countries.currencyOf('IN'), countries.currencyOf('ZZ')]), ['INR', null]);
});
