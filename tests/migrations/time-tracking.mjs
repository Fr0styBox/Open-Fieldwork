// Run from any working directory:
// node --env-file=.env tests/migrations/time-tracking.mjs
// Uses the existing local Docker PostgreSQL container, no Prisma generation.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const connection = new URL(process.env.DATABASE_URL ?? '');
assert.ok(
  ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(connection.hostname),
  'Migration check requires a local DATABASE_URL',
);
assert.equal(connection.protocol, 'postgresql:', 'Expected PostgreSQL DATABASE_URL');
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
const username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
// The generated name is never accepted from environment or command line.
const database = `fieldwork_migration_time_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactDisposableName = /^fieldwork_migration_time_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactDisposableName);
assert.ok(database.length <= 63);
assert.notEqual(database, 'open_fieldwork');
assert.notEqual(database, 'open_fieldwork_test');
const migrations = [
  '202610150001_initial',
  '202610150002_assessments_tax',
  '202610150003_recurring_billing',
  '202610150004_crm',
  '202610150005_time_tracking',
];
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, target = database, expectedFailure = false) {
  assert.ok(target === 'postgres' || target === database, 'Unexpected SQL target');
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
      target,
    ],
    {
      input: text,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  if (expectedFailure) {
    assert.notEqual(result.status, 0, 'Expected SQL invariant violation');
    return result.stderr;
  }
  if (result.error || result.status !== 0)
    throw new Error(`PostgreSQL check failed: ${(result.error?.message ?? result.stderr).slice(0, 1600)}`);
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/time-tracking.mjs',
  migration: migrations.at(-1),
  method:
    'Apply SQL001–004, insert synthetic legacy fixtures, snapshot all legacy columns, apply SQL005, compare and exercise constraints',
  database,
  status: 'RUNNING',
  cleanup: 'PENDING',
  checks: [],
  migrationSha256: {},
};
let created = false;
let failure;
try {
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
  sql(`CREATE DATABASE ${identifier(database)};`, 'postgres');
  created = true;
  evidence.postgresqlVersion = sql('SHOW server_version;');
  for (const migration of migrations.slice(0, 4)) {
    const source = readFileSync(
      resolve(root, 'packages/database/prisma/migrations', migration, 'migration.sql'),
      'utf8',
    );
    sql(source);
    evidence.migrationSha256[migration] = sha256(source);
  }
  sql(`
    INSERT INTO "Company" ("id","name") VALUES ('legacy-company-a','Migration fixture A'),('legacy-company-b','Migration fixture B');
    INSERT INTO "User" ("id","companyId","name","email","passwordHash","hourlyCostCents") VALUES
      ('legacy-worker-a','legacy-company-a','Worker A','migration-a@example.invalid','non-authenticating-test-placeholder',99999),
      ('legacy-worker-a2','legacy-company-a','Worker A2','migration-a2@example.invalid','non-authenticating-test-placeholder',88888),
      ('legacy-worker-b','legacy-company-b','Worker B','migration-b@example.invalid','non-authenticating-test-placeholder',77777);
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES
      ('legacy-client-a','legacy-company-a','Client A','2024-01-01'),('legacy-client-b','legacy-company-b','Client B','2024-01-01');
    INSERT INTO "Job" ("id","companyId","number","clientId","title","subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('legacy-job-a','legacy-company-a',1,'legacy-client-a','Job A',10000,0,10000,'2024-01-01'),
      ('legacy-job-b','legacy-company-b',1,'legacy-client-b','Job B',20000,0,20000,'2024-01-01');
    INSERT INTO "Visit" ("id","companyId","jobId","startAt","endAt","updatedAt") VALUES
      ('legacy-visit-a','legacy-company-a','legacy-job-a','2024-01-01T09:00:00','2024-01-01T10:00:00','2024-01-01');
    INSERT INTO "TimeEntry" ("id","companyId","userId","jobId","visitId","startedAt","endedAt","durationSeconds","durationMinutes","hourlyCostCents","note","createdAt") VALUES
      ('legacy-600ms','legacy-company-a','legacy-worker-a','legacy-job-a',NULL,'2024-01-01T09:00:00.100','2024-01-01T09:00:00.700',1,0,12345,'Legacy 600ms: retained one second','2024-01-01T12:34:56.789'),
      ('legacy-1600ms','legacy-company-a','legacy-worker-a','legacy-job-a','legacy-visit-a','2024-01-01T09:01:00.200','2024-01-01T09:01:01.800',2,0,67890,'Worker''s visit – retained two seconds','2024-01-02T01:02:03.456'),
      ('legacy-61seconds','legacy-company-b','legacy-worker-b','legacy-job-b',NULL,'2024-02-01T10:00:00.000','2024-02-01T10:01:01.000',61,1,98765,NULL,'2024-02-02T03:04:05.678');
  `);
  const fields = data(
    `SELECT json_agg(column_name ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema='public' AND table_name='TimeEntry';`,
  );
  assert.equal(fields.length, 12, 'Unexpected pre-migration TimeEntry columns; update fixture review deliberately');
  const snapshot = () =>
    data(
      `SELECT json_agg(row_to_json(t) ORDER BY t.id) FROM (SELECT ${fields.map(identifier).join(',')} FROM "TimeEntry" WHERE "id" LIKE 'legacy-%') t;`,
    );
  const before = snapshot();
  assert.equal(before.length, 3, 'Preservation requires nonempty legacy fixtures');
  const five = readFileSync(
    resolve(root, 'packages/database/prisma/migrations', migrations[4], 'migration.sql'),
    'utf8',
  );
  sql(five);
  evidence.migrationSha256[migrations[4]] = sha256(five);
  const after = snapshot();
  assert.deepEqual(after, before, 'Every pre-existing TimeEntry value must survive SQL005');
  evidence.originalEntryCount = before.length;
  evidence.checkedFields = fields;
  evidence.unchangedHistoricalValues = true;
  evidence.beforeSnapshotSha256 = sha256(JSON.stringify(before));
  evidence.afterSnapshotSha256 = sha256(JSON.stringify(after));
  evidence.fixtures = before.map((row) => ({
    id: row.id,
    elapsedMilliseconds: Date.parse(row.endedAt + 'Z') - Date.parse(row.startedAt + 'Z'),
    storedSeconds: row.durationSeconds,
    storedMinutes: row.durationMinutes,
    hourlyCostCents: row.hourlyCostCents,
    hasVisit: row.visitId !== null,
  }));
  evidence.checks.push(
    'All 12 legacy fields preserved across three populated rows, including 600ms→1s and 1600ms→2s snapshots and historical wages',
  );
  const backfill = data(`SELECT json_agg(row_to_json(t) ORDER BY t.id) FROM (
    SELECT e."id",e."categoryCode",e."categoryName",c."companyId" AS "categoryCompanyId",c."code" AS "linkedCode",
      e."companyId",e."payable",e."source",e."status",e."version",e."deletedAt",e."approvedAt",e."paidAt",
      e."assessmentId",(e."updatedAt"=e."createdAt") AS "updatedAtPreserved"
    FROM "TimeEntry" e JOIN "TimeCategory" c ON c."id"=e."categoryId" WHERE e."id" LIKE 'legacy-%') t;`);
  assert.equal(backfill.length, 3);
  for (const row of backfill) {
    const expected = row.id === 'legacy-1600ms' ? 'VISIT' : 'JOB';
    assert.equal(row.categoryCode, expected);
    assert.equal(row.linkedCode, expected);
    assert.equal(row.categoryName, expected === 'VISIT' ? 'Visit' : 'Job');
    assert.equal(row.categoryCompanyId, row.companyId);
    assert.equal(row.payable, true);
    assert.equal(row.source, 'MANUAL');
    assert.equal(row.status, 'UNAPPROVED');
    assert.equal(row.version, 1);
    assert.equal(row.updatedAtPreserved, true);
    for (const field of ['deletedAt', 'approvedAt', 'paidAt', 'assessmentId']) assert.equal(row[field], null);
  }
  const counts = data(`SELECT json_agg(row_to_json(t) ORDER BY t."companyId") FROM (
    SELECT "companyId",count(*)::int AS count,count(*) FILTER (WHERE "code"='BREAK' AND NOT "payable")::int AS breaks
    FROM "TimeCategory" WHERE "builtIn" AND "active" GROUP BY "companyId") t;`);
  assert.deepEqual(
    counts.map((row) => [row.count, row.breaks]),
    [
      [8, 1],
      [8, 1],
    ],
  );
  evidence.checks.push(
    'JOB/VISIT category backfill and eight company-owned built-ins per company verified; new metadata initialized without rewriting creation timestamps',
  );
  const running = (id, companyId, userId) => `INSERT INTO "TimeEntry"
    ("id","companyId","userId","categoryId","categoryCode","categoryName","source","startedAt","durationSeconds","durationMinutes","hourlyCostCents","updatedAt")
    SELECT ${quote(id)},${quote(companyId)},${quote(userId)},"id",'GENERAL','General','TIMER','2026-01-01T09:00:00',0,0,1000,'2026-01-01T09:00:00'
    FROM "TimeCategory" WHERE "companyId"=${quote(companyId)} AND "code"='GENERAL';`;
  sql(running('timer-a', 'legacy-company-a', 'legacy-worker-a'));
  const duplicate = sql(running('timer-a-duplicate', 'legacy-company-a', 'legacy-worker-a'), database, true);
  assert.match(duplicate, /23505/);
  assert.match(duplicate, /TimeEntry_one_active_per_employee/);
  sql(running('timer-a2', 'legacy-company-a', 'legacy-worker-a2'));
  sql(running('timer-b', 'legacy-company-b', 'legacy-worker-b'));
  assert.equal(sql(`SELECT count(*) FROM "TimeEntry" WHERE "endedAt" IS NULL AND "deletedAt" IS NULL;`), '3');
  sql(`UPDATE "TimeEntry" SET "endedAt"="startedAt","version"="version"+1 WHERE "id"='timer-a';`);
  assert.equal(sql(`SELECT "durationSeconds" FROM "TimeEntry" WHERE "id"='timer-a' AND "endedAt"="startedAt";`), '0');
  sql(running('timer-a-replacement', 'legacy-company-a', 'legacy-worker-a'));
  assert.equal(sql(`SELECT count(*) FROM "TimeEntry" WHERE "userId"='legacy-worker-a' AND "endedAt" IS NULL;`), '1');
  const invalidManual = sql(`UPDATE "TimeEntry" SET "source"='MANUAL' WHERE "id"='timer-a';`, database, true);
  assert.match(invalidManual, /23514/);
  assert.match(invalidManual, /TimeEntry_dates_check/);
  assert.deepEqual(snapshot(), before, 'Constraint exercises must not alter historical fixtures');
  evidence.checks.push(
    'Database rejects a second active timer with 23505; different employees/companies can run independently; zero-length TIMER stop releases uniqueness; zero-length MANUAL is rejected with 23514',
  );
  evidence.status = 'PASS';
} catch (error) {
  failure = error;
  evidence.status = 'FAIL';
  evidence.error = String(error.message ?? error).slice(0, 1800);
} finally {
  if (created) {
    try {
      // Only this exact successfully created name is ever eligible for cleanup.
      assert.match(database, exactDisposableName);
      sql(`DROP DATABASE ${identifier(database)} WITH (FORCE);`, 'postgres');
      assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
      evidence.cleanup = 'EXACT_DATABASE_DROPPED_AND_ABSENCE_VERIFIED';
    } catch (error) {
      evidence.cleanup = 'FAILED';
      evidence.status = 'FAIL';
      evidence.cleanupError = String(error.message ?? error).slice(0, 1000);
      failure ??= error;
    }
  } else evidence.cleanup = 'DATABASE_NOT_CREATED';
  evidence.completedAt = new Date().toISOString();
  const output = resolve(root, 'test-results/evidence/time-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(
    `Migration preservation check failed; see test-results/evidence/time-migration.json. ${String(failure.message).slice(0, 500)}`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `PASS: ${evidence.originalEntryCount} populated legacy entries, ${evidence.checkedFields.length} preserved fields, category backfill and database timer constraints. Disposable database cleanup verified.`,
  );
}
