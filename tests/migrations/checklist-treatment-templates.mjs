// node --env-file=.env tests/migrations/checklist-treatment-templates.mjs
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
const database = `fieldwork_migration_job_email_templates_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_job_email_templates_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const target = migrations.indexOf('202610180088_checklist_and_treatment_templates');
assert.equal(target, 87, 'Expected migrations 001–087 before 088');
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
  command: 'node --env-file=.env tests/migrations/checklist-treatment-templates.mjs',
  migration: migrations[target],
  method:
    'Apply 001–087; store templates of the eight kinds 087 allows; try a CHECKLIST template (refused); apply 088; store CHECKLIST and CHEMICAL_TREATMENT templates; try invalid writes',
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
  const row = (values = {}) => {
    const item = {
      companyId: 'co-a',
      kind: 'QUOTE',
      subject: 'Quote #{{document_number}}',
      body: 'Hi {{client_name}}',
      updatedById: 'u-a',
      ...values,
    };
    const columns = Object.keys(item);
    return `INSERT INTO "EmailTemplate" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => quote(item[key])).join(',')});`;
  };
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Job email templates fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','job-email-templates-a@example.invalid','Admin A','x','ADMIN');
    ${row()}
    ${row({ kind: 'INVOICE', subject: 'Invoice #{{document_number}}', body: 'You owe {{balance}}' })}
    ${['RECEIPT', 'QUOTE_APPROVED', 'STATEMENT', 'SIGNED_DOCUMENT', 'BOOKING_CONFIRMED', 'REQUEST_RECEIVED'].map((kind) => row({ kind, subject: `${kind} subject`, body: 'Hi {{client_name}}' })).join('\n')}
    COMMIT;`);
  const rows = () => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY kind) FROM "EmailTemplate" t;`);
  const before = rows();
  assert.equal(before.length, 8);
  const early = sql(row({ kind: 'CHECKLIST' }), database, true);
  assert.match(early, /EmailTemplate_content_check/);
  evidence.rejectedBeforeMigration = [
    { label: 'a checklist template before 088', sqlState: early.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null },
  ];
  apply(migrations[target]);
  assert.deepEqual(rows(), before, 'Migration 088 changes no saved template');
  evidence.preservedRows = { EmailTemplate: before.length };
  evidence.checks.push('Before 088 a checklist template is refused; after it the eight saved templates are unchanged');
  sql(row({ kind: 'CHECKLIST', subject: '{{checklist_name}}', body: 'Your saved checklist is attached.' }));
  sql(
    row({
      kind: 'CHEMICAL_TREATMENT',
      subject: 'Treatment record from {{company_name}}',
      body: 'Hi {{client_name}}, your treatment on {{treatment_date}}',
    }),
  );
  assert.equal(sql(`SELECT count(*) FROM "EmailTemplate";`), '10');
  evidence.checks.push('Checklist and chemical treatment templates store beside them');
  const rejected = [];
  const reject = (label, statement, expected) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  reject('an unknown kind', row({ kind: 'REMINDER' }), /EmailTemplate_content_check/);
  reject(
    'a two-line subject on the new kind',
    `UPDATE "EmailTemplate" SET subject = ${quote('Line one\nline two')} WHERE kind = 'CHEMICAL_TREATMENT';`,
    /EmailTemplate_content_check/,
  );
  reject(
    'a blank message on the new kind',
    `UPDATE "EmailTemplate" SET body = '  ' WHERE kind = 'CHEMICAL_TREATMENT';`,
    /EmailTemplate_content_check/,
  );
  reject(
    'a message over 5000 characters',
    `UPDATE "EmailTemplate" SET body = repeat('a', 5001) WHERE kind = 'CHEMICAL_TREATMENT';`,
    /EmailTemplate_content_check/,
  );
  reject('a second checklist template', row({ kind: 'CHECKLIST' }), /EmailTemplate_pkey/);
  evidence.rejectedMutations = rejected;
  assert.equal(sql(`SELECT count(*) FROM "EmailTemplate";`), '10', 'refused writes change nothing');
  evidence.checks.push(
    `${rejected.length} mutations rejected after 088: an unknown kind, a two-line subject, a blank and an over-long message on the new kind (the 085 rules kept), and a duplicate`,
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
  const output = resolve(root, 'test-results/evidence/checklist-treatment-templates-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(
    `Checklist and treatment templates migration verification failed: ${String(failure.message).slice(0, 500)}`,
  );
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
