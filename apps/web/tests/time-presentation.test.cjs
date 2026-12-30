const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../lib/time-presentation.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const context = { exports: {}, Intl, Date, Math, String };
vm.runInNewContext(compiled, context);
const { shiftDate, dateLabel, durationLabel, elapsedSinceSnapshot, timestampFromInput, validEntryRange } =
  context.exports;

test('date-only timesheet navigation crosses year and leap-day boundaries', () => {
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2024-02-28', 1), '2024-02-29');
  assert.equal(shiftDate('2026-03-08', 7), '2026-03-15');
  assert.match(dateLabel('2026-01-01', { year: 'numeric' }), /2026/);
});

test('elapsed presentation resumes from persisted server duration after reload', () => {
  assert.equal(elapsedSinceSnapshot(3700, 1000, 3500), 3702);
  assert.equal(elapsedSinceSnapshot(3705, 0, 1000), 3706);
  assert.equal(elapsedSinceSnapshot(3705, 1000, 999), 3705);
});

test('elapsed display uses hours beyond a day without wrapping the timer', () => {
  assert.equal(durationLabel(90061, true), '25:01:01');
  assert.equal(durationLabel(3661), '1h 01m');
  assert.equal(durationLabel(1, true), '00:00:01');
  assert.equal(durationLabel(-5, true), '00:00:00');
});

test('notes-only edits retain original milliseconds when browser omits zero seconds', () => {
  const original = '2026-10-15T03:30:00.427Z';
  const convert = () => {
    throw new Error('An unchanged timestamp must not be converted');
  };
  assert.equal(timestampFromInput('2026-10-15T09:00', '2026-10-15T09:00:00', original, convert), original);
  assert.equal(timestampFromInput('2026-10-15T09:00:00', '2026-10-15T09:00:00', original, convert), original);
  const nonzeroSeconds = '2026-10-15T03:30:12.427Z';
  assert.equal(
    timestampFromInput('2026-10-15T09:00:12', '2026-10-15T09:00:12', nonzeroSeconds, convert),
    nonzeroSeconds,
  );
});

test('an explicitly changed time is converted rather than preserving the old instant', () => {
  let submitted;
  const result = timestampFromInput('2026-10-15T09:00', '2026-10-15T09:00:12', '2026-10-15T03:30:12.427Z', (value) => {
    submitted = value;
    return '2026-10-15T03:30:00.000Z';
  });
  assert.equal(submitted, '2026-10-15T09:00');
  assert.equal(result, '2026-10-15T03:30:00.000Z');
});

test('existing zero-duration timer entries allow notes edits while manual entries require positive time', () => {
  const instant = '2026-10-15T03:30:00.427Z';
  assert.equal(validEntryRange(instant, instant, 'TIMER'), true);
  assert.equal(validEntryRange(instant, instant, 'MANUAL'), false);
  assert.equal(validEntryRange(instant, '2026-10-15T03:30:00.426Z', 'TIMER'), false);
  assert.equal(validEntryRange(instant, '2026-10-15T03:30:01.427Z', 'MANUAL'), true);
});
