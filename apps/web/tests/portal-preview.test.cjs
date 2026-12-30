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
const preview = load('portal-preview');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Preview links name the client and, for Preview as client, one document and the way back', () => {
  assert.equal(preview.previewHref('c1'), '/portal?preview=c1');
  assert.equal(
    preview.previewHref('c1', { id: 'q9', kind: 'quotes' }),
    '/portal?preview=c1&document=q9&back=%2Fquotes%2Fq9',
  );
  assert.deepEqual(plain(preview.previewTarget('?preview=c1&document=q9&back=%2Fquotes%2Fq9')), {
    clientId: 'c1',
    documentId: 'q9',
    back: '/quotes/q9',
  });
  assert.deepEqual(plain(preview.previewTarget('?preview=c1')), {
    clientId: 'c1',
    documentId: null,
    back: '/clients/c1',
  });
});

test('A client link is not a preview; odd ids and outside return paths are refused', () => {
  assert.equal(preview.previewTarget(''), null);
  assert.equal(preview.previewTarget('?preview=../x'), null);
  assert.equal(plain(preview.previewTarget('?preview=c1&back=https%3A%2F%2Fevil.example')).back, '/clients/c1');
  assert.equal(plain(preview.previewTarget('?preview=c1&back=%2F%2Fevil.example')).back, '/clients/c1');
  assert.equal(plain(preview.previewTarget('?preview=c1&document=a%20b')).documentId, null);
  assert.match(preview.previewNotice('Meera'), /^Preview of Meera's client portal\. It is read-only/);
});
