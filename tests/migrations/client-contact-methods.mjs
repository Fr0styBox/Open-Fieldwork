// node --env-file=.env tests/migrations/client-contact-methods.mjs
// A populated upgrade in one exactly named disposable local database, never the main database.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const connection = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname));
assert.equal(connection.protocol, 'postgresql:');
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
const username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
const database = `fieldwork_migration_methods_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_methods_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const target = migrations.indexOf('202610180076_client_contact_methods');
assert.equal(target, 75, 'Expected migrations 001–075 before 076');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, db = database, failure = false) {
  assert.ok(db === 'postgres' || db === database);
  const result = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'VERBOSITY=verbose',
      '-U',
      username,
      '-d',
      db,
    ],
    { input: text, encoding: 'utf8' },
  );
  if (failure) {
    assert.notEqual(result.status, 0, 'Expected database invariant rejection');
    return result.stderr;
  }
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1800));
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/client-contact-methods.mjs',
  migration: migrations[target],
  method:
    'Apply 001–075; populate a company with clients with and without a phone and email (one with empty strings); apply 076; check they keep every column with Main types and no extras; store typed phones and emails; attempt invalid types, extras and flags; drop the exact disposable database',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
try {
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
  sql(`CREATE DATABASE ${identifier(database)};`, 'postgres');
  created = true;
  evidence.postgresqlVersion = sql('SHOW server_version;');
  const apply = (name) => {
    const source = readFileSync(resolve(dir, name, 'migration.sql'), 'utf8');
    sql(source);
    evidence.migrationSha256[name] = sha(source);
  };
  migrations.slice(0, target).forEach(apply);
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Methods fixture','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,email,phone,"updatedAt") VALUES ('c-full','co-a','Asha Rao','asha@example.invalid','555 0100','2026-10-18T07:00:00.000'),('c-none','co-a','Alder Works',NULL,NULL,'2026-10-18T07:00:00.000'),('c-empty','co-a','Birch','','','2026-10-18T07:00:00.000');
    COMMIT;`);
  const clients = () => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "Client" t;`);
  const before = clients();
  apply(migrations[target]);
  const after = clients();
  const added = ['phoneType', 'phoneReceivesMessages', 'emailType', 'otherPhones', 'otherEmails'];
  assert.deepEqual(
    after.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !added.includes(key)))),
    before,
    'Migration 076 changes no existing column',
  );
  assert.deepEqual(
    after.map((row) => added.map((key) => row[key])),
    before.map(() => ['MAIN', false, 'MAIN', [], []]),
  );
  evidence.preservedRows = { Client: before.length };
  evidence.checks.push(
    'Existing clients keep every column, with Main phone and email types, no messages flag and no extra phones or emails',
  );
  const phone = (number, type = 'MOBILE', receivesMessages = false) => ({ number, type, receivesMessages });
  const email = (address, type = 'WORK') => ({ address, type });
  const set = (id, values) =>
    `UPDATE "Client" SET ${Object.entries(values)
      .map(
        ([key, value]) =>
          `${identifier(key)}=${typeof value === 'object' ? `${quote(JSON.stringify(value))}::jsonb` : typeof value === 'boolean' ? value : quote(value)}`,
      )
      .join(',')} WHERE id=${quote(id)};`;
  sql(
    set('c-full', {
      phoneType: 'WORK',
      phoneReceivesMessages: true,
      emailType: 'PERSONAL',
      otherPhones: [phone('555 0101', 'MOBILE', true), phone('555 0102', 'FAX')],
      otherEmails: [email('office@example.invalid'), email('home@example.invalid', 'OTHER')],
    }),
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array("phoneType","emailType",jsonb_array_length("otherPhones"),jsonb_array_length("otherEmails")) FROM "Client" WHERE id='c-full';`,
    ),
    ['WORK', 'PERSONAL', 2, 2],
  );
  sql(
    set('c-full', {
      otherPhones: Array.from({ length: 10 }, (_, index) => phone(`555 01${String(index).padStart(2, '0')}`)),
    }),
  );
  evidence.checks.push(
    'Typed phone and email, a messages flag, two extra phones and emails, and ten extra phones store',
  );
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(/Client_contact_methods_check/.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  reject('an unknown phone type', set('c-full', { phoneType: 'PAGER' }));
  reject('a phone type on an email', set('c-full', { emailType: 'MOBILE' }));
  reject('messages without a phone', set('c-none', { phoneReceivesMessages: true }));
  reject('messages on an empty phone', set('c-empty', { phoneReceivesMessages: true }));
  reject('an extra phone without a phone', set('c-none', { otherPhones: [phone('555 0103')] }));
  reject('an extra email with an empty email', set('c-empty', { otherEmails: [email('x@example.invalid')] }));
  reject(
    'eleven extra phones',
    set('c-full', {
      otherPhones: Array.from({ length: 11 }, (_, index) => phone(`555 02${String(index).padStart(2, '0')}`)),
    }),
  );
  reject('an extra phone with an unknown type', set('c-full', { otherPhones: [phone('555 0103', 'PAGER')] }));
  reject('an untrimmed extra phone', set('c-full', { otherPhones: [phone(' 555 0103')] }));
  reject(
    'an extra phone without the messages flag',
    set('c-full', { otherPhones: [{ number: '555 0103', type: 'MOBILE' }] }),
  );
  reject('an extra phone with another key', set('c-full', { otherPhones: [{ ...phone('555 0103'), note: 'x' }] }));
  reject('an extra email that is not an address', set('c-full', { otherEmails: [email('office')] }));
  reject(
    'an extra email with a phone type',
    set('c-full', { otherEmails: [email('office@example.invalid', 'MOBILE')] }),
  );
  reject(
    'extras that are not a list',
    set('c-full', { otherEmails: { address: 'office@example.invalid', type: 'WORK' } }),
  );
  assert.equal(sql(`SELECT jsonb_array_length("otherPhones") FROM "Client" WHERE id='c-full';`), '10');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: unknown or mismatched types, a messages flag or extras without a primary phone or email (empty strings included), more than ten extras, malformed, untrimmed or incomplete extra entries and a non-list`,
  );
  evidence.status = 'PASS';
} catch (error) {
  failure = error;
  evidence.status = 'FAIL';
  evidence.error = String(error.message ?? error).slice(0, 1800);
} finally {
  if (created) {
    try {
      assert.match(database, exactName);
      sql(`DROP DATABASE ${identifier(database)} WITH (FORCE);`, 'postgres');
      assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
      evidence.cleanup = 'EXACT_DATABASE_DROPPED_AND_ABSENCE_VERIFIED';
    } catch (error) {
      evidence.cleanup = 'FAILED';
      evidence.status = 'FAIL';
      evidence.cleanupError = String(error.message).slice(0, 1000);
      failure ??= error;
    }
  } else evidence.cleanup = 'DATABASE_NOT_CREATED';
  evidence.completedAt = new Date().toISOString();
  const output = resolve(root, 'test-results/evidence/client-contact-methods-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client contact methods migration verification failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
