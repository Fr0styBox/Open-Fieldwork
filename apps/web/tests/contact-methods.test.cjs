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
    Error,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const methods = load('contact-methods');
const plain = (value) => JSON.parse(JSON.stringify(value));

test("A client's phones and emails in order, the first being the one messages use", () => {
  const client = {
    phone: '555 0100',
    phoneType: 'MOBILE',
    phoneReceivesMessages: true,
    email: 'a@example.invalid',
    emailType: 'PERSONAL',
    otherPhones: [{ number: '555 0101', type: 'FAX', receivesMessages: false }],
    otherEmails: [{ address: 'b@example.invalid', type: 'WORK' }],
  };
  assert.deepEqual(plain(methods.phoneRows(client)), [
    { number: '555 0100', type: 'MOBILE', receivesMessages: true },
    { number: '555 0101', type: 'FAX', receivesMessages: false },
  ]);
  assert.deepEqual(plain(methods.emailRows(client)), [
    { address: 'a@example.invalid', type: 'PERSONAL' },
    { address: 'b@example.invalid', type: 'WORK' },
  ]);
  assert.deepEqual(plain(methods.phoneRows({})), []);
  assert.deepEqual(
    [methods.phoneTypeLabel('FAX'), methods.emailTypeLabel('PERSONAL'), methods.phoneTypeLabel(undefined)],
    ['Fax', 'Personal', 'Main'],
  );
});

test("The form sends the first filled rows as the client's phone and email and drops blank rows", () => {
  const sent = methods.methodsPayload(
    [
      { number: '  ', type: 'MAIN', receivesMessages: true },
      { number: ' 555 0100 ', type: 'HOME', receivesMessages: true },
      { number: '555 0101', type: 'WORK', receivesMessages: false },
    ],
    [
      { address: 'a@example.invalid', type: 'MAIN' },
      { address: '', type: 'WORK' },
    ],
  );
  assert.deepEqual(plain(sent), {
    phone: '555 0100',
    phoneType: 'HOME',
    phoneReceivesMessages: true,
    email: 'a@example.invalid',
    emailType: 'MAIN',
    otherPhones: [{ number: '555 0101', type: 'WORK', receivesMessages: false }],
    otherEmails: [],
  });
  assert.deepEqual(
    plain(methods.methodsPayload([], [])),
    {
      phone: '',
      phoneType: 'MAIN',
      phoneReceivesMessages: false,
      email: '',
      emailType: 'MAIN',
      otherPhones: [],
      otherEmails: [],
    },
    'no phone or email clears them',
  );
  assert.throws(
    () =>
      methods.methodsPayload(
        Array.from({ length: 12 }, (_, index) => ({ number: `555 01${index}`, type: 'MAIN', receivesMessages: false })),
        [],
      ),
    /at most 11 phone numbers/,
  );
});
