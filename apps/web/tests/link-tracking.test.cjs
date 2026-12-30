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
const tracking = load('link-tracking');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Client Basics: UTM tags from the address a form was opened at', () => {
  assert.deepEqual(
    plain(
      tracking.trackingFromSearch(
        '?utm_source=facebook&utm_medium=email&utm_campaign=summer_sale&utm_term=spring+cleanup&utm_content=blue_banner&other=1',
      ),
    ),
    { source: 'facebook', medium: 'email', campaign: 'summer_sale', term: 'spring cleanup', content: 'blue_banner' },
  );
  assert.deepEqual(
    plain(tracking.trackingFromSearch('?source=social%20media')),
    { source: 'social media' },
    'platform links use source=',
  );
  assert.deepEqual(
    plain(tracking.trackingFromSearch('?source=social&utm_source=website')),
    { source: 'website' },
    'utm_source wins',
  );
  assert.equal(tracking.trackingFromSearch(''), null);
  assert.equal(tracking.trackingFromSearch('?utm_source=%20%20&utm_medium='), null, 'blank tags are none');
  assert.equal(
    tracking.trackingFromSearch(`?utm_campaign=${'x'.repeat(250)}`).campaign.length,
    200,
    'cut to 200 characters',
  );
});
