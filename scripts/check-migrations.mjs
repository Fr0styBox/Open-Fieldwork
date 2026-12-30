#!/usr/bin/env node
// Checks the versioned Prisma migrations (never edit an applied migration; schema changes only through new
// versioned migrations). Read-only.
//
//   node scripts/check-migrations.mjs [--base <git revision>]
//
// - Every folder in packages/database/prisma/migrations is <12-digit timestamp>_<snake_name> with a non-empty
//   migration.sql, in strictly increasing order, and migration_lock.toml names postgresql.
// - With --base (CI passes the pull request base): no migration that existed at that revision was
//   changed, renamed or deleted since; only new folders may appear.
// - No migration file runs "prisma db push" style resets (DROP SCHEMA public) or drops the Prisma history table.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = 'packages/database/prisma/migrations';

export function checkMigrations({ dir = resolve(root, MIGRATIONS), changed = [], added = [] } = {}) {
  const problems = [];
  const names = readdirSync(dir)
    .filter((name) => statSync(resolve(dir, name)).isDirectory())
    .sort();
  let previous = '';
  for (const name of names) {
    if (!/^\d{12}_[a-z0-9_]+$/.test(name)) problems.push(`${name}: folder names are <12-digit timestamp>_<snake_case>`);
    if (name.slice(0, 12) <= previous.slice(0, 12)) problems.push(`${name}: its timestamp does not follow ${previous}`);
    previous = name;
    const file = resolve(dir, name, 'migration.sql');
    if (!existsSync(file) || !readFileSync(file, 'utf8').trim()) {
      problems.push(`${name}: migration.sql is missing or empty`);
      continue;
    }
    const sql = readFileSync(file, 'utf8');
    if (/DROP\s+SCHEMA\s+(IF\s+EXISTS\s+)?"?public"?/i.test(sql)) problems.push(`${name}: drops the public schema`);
    if (/DROP\s+TABLE\s+(IF\s+EXISTS\s+)?"?_prisma_migrations"?/i.test(sql))
      problems.push(`${name}: drops the Prisma migration history`);
  }
  // A migration added since the base must come after every migration that already existed (Prisma applies in name order).
  const existing = names.filter((name) => !added.includes(name));
  for (const name of added) {
    const later = existing.filter((other) => other > name);
    if (later.length)
      problems.push(
        `${name}: added before the existing ${later.at(-1)}; a new migration must sort after every applied one`,
      );
  }
  const lock = resolve(dir, 'migration_lock.toml');
  if (!existsSync(lock) || !/provider\s*=\s*"postgresql"/.test(readFileSync(lock, 'utf8')))
    problems.push('migration_lock.toml must name provider = "postgresql"');
  for (const { status, path } of changed)
    problems.push(
      `${path}: ${status === 'D' ? 'deleted' : status.startsWith('R') ? 'renamed' : 'changed'} after it existed; applied migrations are never edited (add a corrective migration)`,
    );
  return { count: names.length, latest: names.at(-1), problems };
}

/** Migration files changed since <base>: changed ones (M, D, R; never allowed) and added folders (A). */
export function changedSince(base) {
  const output = execFileSync('git', ['diff', '--name-status', '-M', base, 'HEAD', '--', MIGRATIONS], {
    cwd: root,
    encoding: 'utf8',
  });
  const rows = output
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'));
  const changed = rows.filter(([status]) => !status.startsWith('A')).map(([status, path]) => ({ status, path }));
  const added = [
    ...new Set(
      rows
        .filter(([status]) => status.startsWith('A'))
        .map(([, path]) => path.split('/').at(-2))
        .filter((name) => /^\d{12}_/.test(name ?? '')),
    ),
  ];
  return { changed, added };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--base');
  let changed = [],
    added = [];
  if (i > 0) {
    const base = process.argv[i + 1];
    try {
      execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], { cwd: root, stdio: 'ignore' });
      ({ changed, added } = changedSince(base));
    } catch {
      console.log(`base ${base} is not available here; checking the folder only`);
    }
  }
  const result = checkMigrations({ changed, added });
  for (const problem of result.problems) console.log(`FAIL ${problem}`);
  console.log(`${result.problems.length ? 'FAILED' : 'PASSED'}: ${result.count} migrations, latest ${result.latest}`);
  process.exit(result.problems.length ? 1 : 0);
}
