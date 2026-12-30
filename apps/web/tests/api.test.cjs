const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');

function client(response) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/api.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, Intl, Date, Map, Set, Error, fetch: async () => response };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

test('directory pagination uses total header instead of counting only visible rows', async () => {
  const api = client(
    new Response(JSON.stringify([{ id: 'a' }, { id: 'b' }]), {
      headers: { 'content-type': 'application/json', 'x-total-count': '67' },
    }),
  );
  const result = await api.apiCollection('clients?limit=2&offset=10');
  assert.equal(result.total, 67);
  assert.equal(result.items.length, 2);
});

test('array endpoints without pagination metadata retain their actual count', async () => {
  const api = client(new Response(JSON.stringify([{ id: 'a' }]), { headers: { 'content-type': 'application/json' } }));
  const result = await api.apiCollection('tags');
  assert.equal(result.total, 1);
});

test('validation responses retain actionable field errors for edit forms', async () => {
  const api = client(
    new Response(
      JSON.stringify({
        message: 'Validation failed',
        errors: { fieldErrors: { email: ['Invalid email'] }, formErrors: [] },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    ),
  );
  await assert.rejects(
    api.save('clients/client-id', { email: 'invalid' }, 'PATCH'),
    (error) => error.status === 400 && error.message === 'email: Invalid email',
  );
});

test('unauthorized calls remain errors instead of appearing as an empty directory', async () => {
  const api = client(
    new Response(JSON.stringify({ message: 'Unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await assert.rejects(api.apiCollection('clients'), (error) => error.status === 401);
});
