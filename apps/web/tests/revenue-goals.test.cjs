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
    Math,
    Number,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const goals = load('revenue-goals');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Progress reads as a whole percentage, with one decimal below ten percent', () => {
  assert.deepEqual([0, -5, 13, 250, 999, 1000, 2599, 10000, 15000].map(goals.progressLabel), [
    '0%',
    '0%',
    '0.1%',
    '2.5%',
    '9.9%',
    '10%',
    '25%',
    '100%',
    '150%',
  ]);
});

test('Bars and the monthly target line share one scale', () => {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    revenueCents: i === 1 ? 50 : i === 2 ? 200 : 0,
    cumulativeCents: 0,
  }));
  const scale = goals.chartScale(months, 100);
  assert.deepEqual(plain(scale.bars.slice(0, 4)), [0, 25, 100, 0]);
  assert.equal(scale.target, 50);
  assert.equal(goals.chartScale(months, null).target, null);
  assert.equal(
    plain(
      goals.chartScale(
        months.map((m) => ({ ...m, revenueCents: 0 })),
        null,
      ).bars,
    )[0],
    0,
    'an empty year does not divide by zero',
  );
});

test('A goal is a positive amount with at most two decimals', () => {
  assert.equal(goals.goalCents('250000'), 25000000);
  assert.equal(goals.goalCents(' 2,50,000.50 '), 25000050);
  for (const bad of ['0', '-5', 'abc', '1.234', '', '20000001']) assert.equal(goals.goalCents(bad), null, bad);
});
