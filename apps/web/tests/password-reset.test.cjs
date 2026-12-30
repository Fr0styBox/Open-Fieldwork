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
    URLSearchParams,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const reset = load('password-reset');

// The reset link's token, quick password checks and who sees the administrator action.
test('the token comes from the link fragment only when it has the right shape', () => {
  const token = 'A'.repeat(40) + '_-9';
  assert.equal(reset.resetTokenFrom(`#token=${token}`), token);
  assert.equal(reset.resetTokenFrom(`token=${token}`), token);
  assert.equal(reset.resetTokenFrom('#token=short'), null);
  assert.equal(reset.resetTokenFrom(''), null);
  assert.equal(reset.resetTokenFrom(`#other=${token}`), null);
});

test('a new password needs 12 to 200 characters and a matching confirmation', () => {
  assert.equal(reset.newPasswordProblem('short', 'short'), 'Use at least 12 characters.');
  assert.equal(reset.newPasswordProblem('x'.repeat(201), 'x'.repeat(201)), 'Use at most 200 characters.');
  assert.equal(reset.newPasswordProblem('long enough pass', 'long enough pas'), 'The two passwords do not match.');
  assert.equal(reset.newPasswordProblem('long enough pass', 'long enough pass'), null);
});

test('administrators see Reset password for active members with the same or a lower role, not for themselves', () => {
  const admin = { id: 'a', role: 'ADMIN' };
  assert.equal(reset.canSendReset(admin, { id: 'f', role: 'FIELD' }), true);
  assert.equal(reset.canSendReset(admin, { id: 'o', role: 'OFFICE', active: true }), true);
  assert.equal(reset.canSendReset(admin, { id: 'b', role: 'ADMIN' }), true);
  assert.equal(reset.canSendReset(admin, { id: 'a', role: 'ADMIN' }), false);
  assert.equal(reset.canSendReset(admin, { id: 'f', role: 'FIELD', active: false }), false);
  assert.equal(reset.canSendReset({ id: 'o', role: 'OFFICE' }, { id: 'f', role: 'FIELD' }), false);
});
