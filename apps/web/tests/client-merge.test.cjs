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
const merge = load('client-merge');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Merge duplicate clients: what moves and what the primary takes, in words', () => {
  assert.deepEqual(
    plain(
      merge.mergeMoveLines({
        properties: 1,
        quotes: 2,
        jobs: 0,
        invoices: 1,
        initialBalances: 1,
        notes: 3,
        tags: 1,
        messages: 2,
      }),
    ),
    ['1 property', '2 quotes', '1 invoice', '1 initial balance', '3 notes', '1 tag', '2 sent messages'],
    'kinds with nothing to move are left out',
  );
  assert.deepEqual(plain(merge.mergeMoveLines({})), []);
  const names = { primary: 'Asha Rao', secondary: 'A. Rao' };
  assert.deepEqual(
    plain(
      merge.mergeDetailLines(
        {
          fills: ['phone', 'billingAddress'],
          keepsAsContact: { email: 'asha.work@example.invalid', phone: null },
          keepsNotesAsNote: true,
          portalLinksStopped: 2,
        },
        names,
      ),
    ),
    [
      "Asha Rao's empty phone and billing address are filled from A. Rao.",
      "A. Rao's email asha.work@example.invalid is kept as a contact.",
      "A. Rao's internal notes are kept as a note.",
      "A. Rao's client hub links stop working.",
    ],
  );
  assert.deepEqual(
    plain(
      merge.mergeDetailLines(
        {
          fills: ['notes', 'leadSourceId'],
          keepsAsContact: { email: 'a@example.invalid', phone: '555 0100' },
          keepsNotesAsNote: false,
          portalLinksStopped: 1,
        },
        names,
      ),
    ),
    [
      "Asha Rao's empty internal notes and lead source are filled from A. Rao.",
      "A. Rao's email a@example.invalid and phone 555 0100 are kept as a contact.",
      "A. Rao's client hub link stops working.",
    ],
  );
  assert.deepEqual(
    plain(
      merge.mergeDetailLines(
        { fills: [], keepsAsContact: null, keepsNotesAsNote: false, portalLinksStopped: 0 },
        names,
      ),
    ),
    [],
  );
});
