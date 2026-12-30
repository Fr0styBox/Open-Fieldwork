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
// Values made in another VM context compare by structure, not prototype.
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Who one email goes to, chosen in the send dialog', () => {
  const { emptyRecipientState, recipientChoice, typedAddresses, toggled, recipientRole, clientEmailLabel } =
    load('email-recipients');
  const options = {
    recipients: [
      { name: 'Mira', email: 'mira@example.invalid', source: 'PRIMARY' },
      { name: 'Accounts', email: 'Accounts@example.invalid', source: 'CONTACT' },
    ],
    clientEmails: [{ address: 'mira.work@example.invalid', type: 'WORK' }],
    maxOthers: 2,
  };
  assert.deepEqual(plain(recipientChoice(options, emptyRecipientState)), { choice: null, problem: null }, 'unchanged');
  assert.deepEqual(plain(typedAddresses(' a@example.invalid, b@example.invalid;\nc@example.invalid ')), [
    'a@example.invalid',
    'b@example.invalid',
    'c@example.invalid',
  ]);
  assert.deepEqual(
    plain(
      recipientChoice(options, {
        leftOut: ['accounts@example.invalid'],
        clientPicked: ['mira.work@example.invalid'],
        typed: 'site@example.invalid, SITE@example.invalid',
      }),
    ),
    {
      choice: { leaveOut: ['accounts@example.invalid'], others: ['mira.work@example.invalid', 'site@example.invalid'] },
      problem: null,
    },
  );
  assert.equal(
    recipientChoice(options, { ...emptyRecipientState, typed: 'site@example' }).problem,
    '“site@example” is not an email address.',
  );
  assert.equal(
    recipientChoice(options, { ...emptyRecipientState, typed: 'MIRA@example.invalid' }).problem,
    'MIRA@example.invalid already receives this email.',
  );
  assert.equal(
    recipientChoice(options, { ...emptyRecipientState, typed: 'a@example.invalid b@example.invalid c@example.invalid' })
      .problem,
    'Add at most 2 other addresses.',
  );
  assert.equal(
    recipientChoice(options, { ...emptyRecipientState, leftOut: ['mira@example.invalid', 'accounts@example.invalid'] })
      .problem,
    'Choose at least one recipient.',
  );
  assert.deepEqual(
    plain(
      recipientChoice(options, {
        leftOut: ['mira@example.invalid', 'accounts@example.invalid'],
        clientPicked: [],
        typed: 'site@example.invalid',
      }).choice,
    ),
    { leaveOut: ['mira@example.invalid', 'accounts@example.invalid'], others: ['site@example.invalid'] },
  );
  assert.deepEqual(
    plain(recipientChoice({ ...options, recipients: [] }, emptyRecipientState)),
    { choice: null, problem: null },
    'nobody to send to stays an offline send',
  );
  assert.deepEqual(plain(toggled(['A@example.invalid'], 'a@example.invalid', false)), []);
  assert.deepEqual(plain(toggled([], 'a@example.invalid', true)), ['a@example.invalid']);
  assert.equal(recipientRole(options.recipients[1]), 'contact');
  assert.equal(clientEmailLabel('WORK'), "The client's work email");
});
