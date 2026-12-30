// Runs the integration suites (tests/integration/*.test.mjs) against the compiled API.
//
//   pnpm test:integration                    every suite
//   pnpm test:integration quotes deposits    only the suites whose file name contains one of these words
//   INTEGRATION_SET=essential                the security-critical suites only
//   INTEGRATION_PARTS=1                      how many parts run side by side (default: up to 4, by CPU count)
//
// The suites are divided into parts that run at the same time. Each part has its own database (open_fieldwork_test_<n>)
// and API port (4200 + n), and runs its suites one after another. The development database is never used. A new
// *.test.mjs file is picked up by itself. Build the API first: the suites start apps/api/dist/main.js.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';

if (!existsSync('apps/api/dist/main.js'))
  throw new Error('Build the API first: pnpm --filter @open-fieldwork/api build');
const databaseUrl = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname))
  throw new Error('Integration tests require a local database');

const directory = 'tests/integration/';
const suites = readdirSync(directory)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();
// Authorization sweeps over every documented route, office permissions, the core workflow with its cross-company
// isolation checks, staff sign-in protection (MFA, password reset), client portal sign-in links, SNS webhook signatures
// and suppressions, the S3 key prefix and the SES API mode.
const essential = [
  'authorization-matrix',
  'admin-settings-matrix',
  'permissions',
  'workflow',
  'mfa',
  'password-reset',
  'client-hub-sign-in',
  'email-feedback',
  'storage-prefix',
  'ses-api',
].map((name) => `${name}.test.mjs`);
const set = process.env.INTEGRATION_SET || 'full';
if (!['full', 'essential'].includes(set)) throw new Error(`INTEGRATION_SET must be full or essential, not ${set}`);
const missing = essential.filter((name) => !suites.includes(name));
if (missing.length) throw new Error(`Essential suites are missing: ${missing.join(', ')}`);

const words = process.argv.slice(2).filter((word) => word !== '--');
const chosen = suites.filter(
  (name) =>
    (set === 'full' || essential.includes(name)) && (!words.length || words.some((word) => name.includes(word))),
);
if (!chosen.length) throw new Error(`No integration suite matches ${words.join(' ')}`);

const wanted = Number(
  process.env.INTEGRATION_PARTS || Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
);
if (!Number.isInteger(wanted) || wanted < 1 || wanted > 16) throw new Error('INTEGRATION_PARTS must be from 1 to 16');
// The largest suites first, each to the part with the least work so far (file size stands in for running time).
const parts = Array.from({ length: Math.min(wanted, chosen.length) }, () => ({ size: 0, suites: [] }));
for (const { name, size } of chosen
  .map((name) => ({ name, size: statSync(directory + name).size }))
  .sort((a, b) => b.size - a.size)) {
  const part = parts.reduce((least, candidate) => (candidate.size < least.size ? candidate : least));
  part.size += size;
  part.suites.push(directory + name);
}

const compose = (...args) =>
  spawnSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'open_fieldwork', '-d', 'postgres', ...args],
    {
      encoding: 'utf8',
    },
  );
const existing = compose('-tAc', 'SELECT datname FROM pg_database');
if (existing.status !== 0) throw new Error('Start the local services with pnpm infra:up first');
const databases = new Set(existing.stdout.split('\n').map((line) => line.trim()));

mkdirSync('test-results', { recursive: true });
console.log(`Integration tests: ${chosen.length} of ${suites.length} suites in ${parts.length} part(s)`);
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const running = [];
function run(command, args, env, log, shell = false) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, shell });
    running.push(child);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on('close', (code) => resolve(code ?? 1));
  });
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    for (const child of running) child.kill();
    process.exit(1);
  });

const results = await Promise.all(
  parts.map(async (part, index) => {
    const started = Date.now();
    const database = `open_fieldwork_test_${index + 1}`;
    const report = `test-results/integration-${index + 1}.log`;
    const log = createWriteStream(report);
    if (!databases.has(database) && compose('-c', `CREATE DATABASE ${database}`).status !== 0)
      throw new Error(`Could not create ${database}`);
    const url = new URL(databaseUrl);
    url.pathname = `/${database}`;
    const env = {
      ...process.env,
      DATABASE_URL: url.toString(),
      PORT: String(4201 + index),
      HOST: '127.0.0.1',
      WEB_ORIGIN: 'http://localhost:3100',
      NODE_ENV: 'test',
      SMTP_PORT: process.env.MAILPIT_SMTP_PORT || '51025',
      S3_PUBLIC_ENDPOINT: 'http://localhost:59000',
    };
    const windows = process.platform === 'win32';
    const migrated = await run(pnpm, ['--filter', '@open-fieldwork/database', 'migrate'], env, log, windows);
    const code =
      migrated ||
      (await run(
        process.execPath,
        [
          '--test',
          '--test-concurrency=1',
          '--test-reporter=spec',
          '--test-reporter-destination=stdout',
          '--test-reporter=junit',
          `--test-reporter-destination=test-results/integration-${index + 1}.xml`,
          ...part.suites,
        ],
        env,
        log,
      ));
    await new Promise((resolve) => log.end(resolve));
    const text = readFileSync(report, 'utf8');
    const count = (label) => Number(text.match(new RegExp(`^ℹ ${label} (\\d+)$`, 'm'))?.[1] ?? 0);
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(
      `  part ${index + 1}: ${code ? 'FAILED' : 'passed'}, ${part.suites.length} suites, ${count('pass')} passed, ${count('fail')} failed, ${seconds} s (${report})`,
    );
    // The spec reporter lists every failure again at the end.
    if (code)
      console.log(text.slice(text.lastIndexOf('✖ failing tests:') >= 0 ? text.lastIndexOf('✖ failing tests:') : -8000));
    return { code, passed: count('pass'), failed: count('fail') };
  }),
);
const total = (key) => results.reduce((sum, result) => sum + result[key], 0);
const failed = results.some((result) => result.code);
console.log(`Integration tests ${failed ? 'FAILED' : 'passed'}: ${total('passed')} passed, ${total('failed')} failed`);
process.exit(failed ? 1 : 0);
