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
    Number,
    Math,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const taxes = load('taxes');
const plain = (value) => JSON.parse(JSON.stringify(value));
const gst = {
  id: 'gst',
  name: 'GST',
  kind: 'RATE',
  rateBps: 500,
  archived: false,
  isDefault: false,
  components: [{ name: 'GST', rateBps: 500 }],
  members: [],
};
const both = {
  id: 'both',
  name: 'GST + PST',
  kind: 'GROUP',
  rateBps: 1200,
  archived: false,
  isDefault: true,
  components: [
    { name: 'GST', rateBps: 500 },
    { name: 'PST', rateBps: 700 },
  ],
  members: [],
};

test('totals show each rate of a named tax, adding up to the tax', () => {
  assert.deepEqual(plain(taxes.taxRows({ taxBps: 1200, taxCents: 1275, taxComponents: both.components })), [
    { label: 'GST (5%)', cents: 531 },
    { label: 'PST (7%)', cents: 744 },
  ]);
  assert.deepEqual(plain(taxes.taxRows({ taxBps: 1250, taxCents: 100 })), [{ label: 'Tax (12.5%)', cents: 100 }]);
  assert.equal(taxes.taxLabel(both), 'GST + PST · 12%');
});

test('editors match a saved named tax by name and rate, otherwise a custom rate', () => {
  assert.equal(taxes.taxChoice({ taxName: 'gst + pst', taxBps: 1200 }, [gst, both]), 'both');
  assert.equal(
    taxes.taxChoice({ taxName: 'GST + PST', taxBps: 1300 }, [gst, both]),
    taxes.CUSTOM,
    'a changed rate no longer matches',
  );
  assert.equal(taxes.taxChoice({ taxName: null, taxBps: 500 }, [gst]), taxes.CUSTOM);
  assert.equal(taxes.taxChoice({ taxName: 'GST', taxBps: 500 }, [{ ...gst, archived: true }]), taxes.CUSTOM);
});

test('the request sends a tax id or a custom rate', () => {
  assert.deepEqual(plain(taxes.taxBody('both', 3)), { taxId: 'both' });
  assert.deepEqual(plain(taxes.taxBody(taxes.CUSTOM, 12.5)), { taxId: null, taxBps: 1250 });
  assert.throws(() => taxes.taxBody(taxes.CUSTOM, 101), /between 0% and 100%/);
});
