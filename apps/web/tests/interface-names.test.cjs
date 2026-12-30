const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The interface names the product consistently as "Open Fieldwork". A bare "Fieldwork" in interface code (comments
// aside) is a leftover of the earlier working name.
const files = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? files(path.join(dir, entry.name))
        : /\.(tsx|ts)$/.test(entry.name)
          ? [path.join(dir, entry.name)]
          : [],
    );
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('interface code names the product "Open Fieldwork" (components, app and lib, comments aside)', () => {
  const offenders = ['components', 'app', 'lib']
    .flatMap((dir) => files(path.join(__dirname, '..', dir)))
    .flatMap((file) =>
      withoutComments(fs.readFileSync(file, 'utf8'))
        .split('\n')
        .map((line, index) => ({ file: path.relative(path.join(__dirname, '..'), file), line: index + 1, text: line })),
    )
    .filter((row) => /(?<!Open )\bFieldwork\b/.test(row.text));
  assert.deepEqual(
    offenders.map((row) => `${row.file}:${row.line}: ${row.text.trim().slice(0, 120)}`),
    [],
  );
});
