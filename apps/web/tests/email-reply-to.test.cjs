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
const reply = load('email-reply-to');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Email Replies and Notifications: choices read and round-trip', () => {
  assert.deepEqual(
    ['SENDER', 'COMPANY', 'USER:u1'].map((value) => plain(reply.choiceFrom(value))),
    [{ target: 'SENDER' }, { target: 'COMPANY' }, { target: 'USER', userId: 'u1' }],
  );
  assert.deepEqual(
    [reply.choiceValue({ target: 'SENDER' }), reply.choiceValue({ target: 'USER', userId: 'u1' })],
    ['SENDER', 'USER:u1'],
  );
  const item = { choices: [{ id: 'u1', name: 'Asha', email: 'asha@example.invalid' }] };
  assert.deepEqual(plain(reply.replyOptions(item, 'office@example.invalid').map((option) => option.label)), [
    'The person who sends each email',
    'The company email (office@example.invalid)',
    'Asha (asha@example.invalid)',
  ]);
  assert.deepEqual(
    plain(reply.replyOptions(item, null, 'Me (the person sending it)').map((option) => option.value)),
    ['SENDER', 'USER:u1'],
    'no company email, no company choice',
  );
  assert.deepEqual(
    [
      reply.replySummary({ target: 'SENDER', userName: null }, null),
      reply.replySummary({ target: 'COMPANY', userName: null }, 'office@example.invalid'),
      reply.replySummary({ target: 'USER', userName: 'Asha' }, null),
    ],
    [
      'Replies go to the person who sends each email',
      'Replies go to the company email (office@example.invalid)',
      'Replies go to Asha',
    ],
  );
  assert.deepEqual(Object.keys(reply.replyItemLabels), ['REQUESTS', 'QUOTES', 'JOBS', 'INVOICES']);
});
