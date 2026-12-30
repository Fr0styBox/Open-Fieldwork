import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const databaseUrl = new URL(process.env.DATABASE_URL);
if (
  !/^\/open_fieldwork_test(_\d+)?$/.test(databaseUrl.pathname) ||
  !['127.0.0.1', 'localhost'].includes(databaseUrl.hostname)
)
  throw new Error('Checklist integration tests require the local open_fieldwork_test database');
const db = new PrismaClient();
const suffix = randomUUID().slice(0, 8),
  password = `Checklist-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  admin,
  office,
  field,
  colleague,
  outsider;
let adminCookie, officeCookie, fieldCookie, colleagueCookie, foreignCookie;
let client,
  oldJob,
  oldVisit,
  completedVisit,
  cancelledVisit,
  template,
  job,
  visit,
  secondVisit,
  assessment,
  instance,
  revisedInstance;

async function response(method, path, body, cookie = adminCookie) {
  return fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function api(method, path, body, cookie = adminCookie) {
  const r = await response(method, path, body, cookie),
    text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: r.status, data, headers: r.headers };
}
async function ok(method, path, body, cookie = adminCookie) {
  const r = await api(method, path, body, cookie);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function login(user) {
  const r = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(r.status, 201);
  return r.headers.get('set-cookie').split(';')[0];
}
const fieldDefinition = (id, type, extra = {}) => ({
  id,
  type,
  label: id.replaceAll('_', ' '),
  required: true,
  ...extra,
});
const definition = {
  sections: [
    {
      id: 'inspection',
      title: 'Site inspection',
      fields: [
        fieldDefinition('name', 'SHORT_TEXT'),
        fieldDefinition('notes', 'LONG_TEXT'),
        fieldDefinition('condition', 'DROPDOWN', { options: ['Good', 'Needs attention'] }),
        fieldDefinition('safe', 'CHECKBOX'),
        fieldDefinition('reading', 'NUMBER'),
        fieldDefinition('photos', 'IMAGE'),
        fieldDefinition('date', 'DATE'),
        fieldDefinition('signature', 'SIGNATURE'),
        fieldDefinition('extra_photos', 'IMAGE', { required: false }),
      ],
    },
  ],
};
const templateBody = (extra = {}) => ({
  name: `Inspection ${suffix}`,
  description: 'Synthetic field inspection',
  autoAttachJobs: true,
  autoAttachAssessments: true,
  ...structuredClone(definition),
  ...extra,
});
const createJob = (title) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title,
    lineItems: [{ name: 'Inspection', quantity: 1, unitPriceCents: 2500 }],
  });
const createVisit = (jobId, day, assignedUserIds = [field.id]) =>
  ok('POST', `/jobs/${jobId}/visits`, {
    startAt: `2040-01-${day}T04:30:00.000Z`,
    endAt: `2040-01-${day}T05:30:00.000Z`,
    assignedUserIds,
  });
const save = (entry, answers, cookie = fieldCookie, extra = {}) =>
  ok(
    'POST',
    `/checklist-instances/${entry.id}/save`,
    { version: entry.version, idempotencyKey: randomUUID(), answers, ...extra },
    cookie,
  );
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
async function upload(entry, fieldId, cookie = fieldCookie) {
  const asset = await ok(
    'POST',
    `/checklist-instances/${entry.id}/assets`,
    { fieldId, fileName: `${fieldId}.png`, contentType: 'image/png', size: pixel.length },
    cookie,
  );
  const put = await fetch(asset.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: pixel });
  assert.equal(put.status, 200);
  const sealed = await ok('POST', `/checklist-assets/${asset.id}/complete`, undefined, cookie);
  assert.equal(sealed.status, 'READY');
  return asset;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Checklist verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Checklist isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  async function user(name, role, companyId = company.id) {
    return db.user.create({
      data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  }
  [admin, office, field, colleague, outsider] = await Promise.all([
    user('checklist-admin', 'ADMIN'),
    user('checklist-office', 'OFFICE'),
    user('checklist-field', 'FIELD'),
    user('checklist-colleague', 'FIELD'),
    user('checklist-outsider', 'ADMIN', foreignCompany.id),
  ]);
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });
  let ready = false;
  for (let attempt = 0; attempt < 240; attempt++) {
    if (server.exitCode !== null) throw new Error(`Checklist API exited: ${logs}`);
    try {
      if ((await fetch(base + '/health')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  assert.ok(ready, `Checklist API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, colleagueCookie, foreignCookie] = await Promise.all(
    [admin, office, field, colleague, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Checklist client ${suffix}`,
    email: `client-${suffix}@example.invalid`,
  });
  oldJob = await createJob('Job before checklist auto attachment');
  oldVisit = await createVisit(oldJob.id, '01');
  completedVisit = await createVisit(oldJob.id, '02');
  cancelledVisit = await createVisit(oldJob.id, '03');
  await ok('PATCH', `/visits/${completedVisit.id}`, { status: 'COMPLETED' });
  await ok('PATCH', `/visits/${cancelledVisit.id}`, { status: 'CANCELLED' });
});
after(async () => {
  // A report email left queued here must not be claimed by another suite's worker.
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('checklist templates and automatic work attachment', async (t) => {
  await t.test('template management requires admin and definitions reject ambiguous field IDs', async () => {
    assert.equal((await api('POST', '/checklist-templates', templateBody(), fieldCookie)).status, 403);
    assert.equal((await api('POST', '/checklist-templates', templateBody(), officeCookie)).status, 403);
    const duplicate = templateBody();
    duplicate.sections[0].fields[1].id = 'name';
    assert.equal((await api('POST', '/checklist-templates', duplicate)).status, 400);
    const reserved = templateBody();
    reserved.sections[0].fields[0].id = '__proto__';
    assert.equal((await api('POST', '/checklist-templates', reserved)).status, 400);
    assert.equal(
      (await api('POST', '/checklist-templates', { ...templateBody(), companyId: foreignCompany.id })).status,
      400,
    );
    template = await ok('POST', '/checklist-templates', templateBody());
    assert.equal(template.version, 1);
    assert.ok(
      (await ok('GET', '/checklist-templates', undefined, officeCookie)).some((item) => item.id === template.id),
    );
    assert.equal((await api('GET', `/checklist-templates/${template.id}`, undefined, foreignCookie)).status, 404);
    assert.equal((await api('GET', '/checklist-templates', undefined, fieldCookie)).status, 403);
  });
  await t.test('new jobs and assessments capture templates without changing existing visits', async () => {
    assert.deepEqual(await ok('GET', `/visits/${oldVisit.id}/checklists`), []);
    job = await createJob('Automatic inspection attachment');
    visit = await createVisit(job.id, '04');
    secondVisit = await createVisit(job.id, '05', [colleague.id]);
    const entries = await ok('GET', `/visits/${visit.id}/checklists`, undefined, fieldCookie);
    assert.equal(entries.length, 1);
    instance = entries[0];
    assert.equal(instance.templateId, template.id);
    assert.equal(instance.savedAt, null);
    assert.equal(instance.progress.requiredCount, 8);
    assert.equal(instance.progress.answeredRequiredCount, 0);
    const request = await ok('POST', '/requests', { clientId: client.id, title: 'Checklist assessment' });
    assessment = await ok('POST', `/requests/${request.id}/assessment`, {
      startAt: '2040-01-06T04:30:00Z',
      endAt: '2040-01-06T05:30:00Z',
      assignedUserIds: [field.id],
    });
    const forms = await ok('GET', `/assessments/${assessment.id}/checklists`, undefined, fieldCookie);
    assert.equal(forms.length, 1);
    assert.equal(forms[0].targetType, 'ASSESSMENT');
  });
  await t.test('manual job attachment is idempotent and leaves completed or cancelled visits untouched', async () => {
    await ok('POST', `/jobs/${oldJob.id}/checklists`, { templateId: template.id }, officeCookie);
    await ok('POST', `/jobs/${oldJob.id}/checklists`, { templateId: template.id }, officeCookie);
    assert.equal((await ok('GET', `/visits/${oldVisit.id}/checklists`)).length, 1);
    assert.deepEqual(await ok('GET', `/visits/${completedVisit.id}/checklists`), []);
    assert.deepEqual(await ok('GET', `/visits/${cancelledVisit.id}/checklists`), []);
    assert.equal(
      (await api('POST', `/visits/${visit.id}/checklists`, { templateId: template.id }, fieldCookie)).status,
      403,
    );
    assert.equal(
      (await api('POST', `/jobs/${job.id}/checklists`, { templateId: template.id }, foreignCookie)).status,
      404,
    );
  });
  await t.test('template revisions preserve existing and future visits of the original bound job', async () => {
    const changed = templateBody({ name: `Revised inspection ${suffix}` });
    changed.sections[0].fields[0].label = 'Renamed client question';
    const revised = await ok('PATCH', `/checklist-templates/${template.id}`, { ...changed, version: template.version });
    assert.equal(revised.version, 2);
    assert.equal((await api('PATCH', `/checklist-templates/${template.id}`, { ...changed, version: 1 })).status, 409);
    const original = await ok('GET', `/checklist-instances/${instance.id}`);
    assert.equal(original.templateName, template.name);
    assert.equal(original.definition.sections[0].fields[0].label, 'name');
    const futureVisit = await createVisit(job.id, '07');
    assert.equal(
      (await ok('GET', `/visits/${futureVisit.id}/checklists`))[0].templateRevisionId,
      instance.templateRevisionId,
    );
    const newJob = await createJob('New job after template revision');
    const newVisit = await createVisit(newJob.id, '08');
    revisedInstance = (await ok('GET', `/visits/${newVisit.id}/checklists`))[0];
    assert.equal(revisedInstance.templateRevisionId, revised.currentRevisionId);
    template = revised;
  });
  await t.test('quote conversion and recurring schedules materialize independent empty responses', async () => {
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: 'Checklist conversion',
      lineItems: [{ name: 'Inspection', quantity: 1, unitPriceCents: 2500 }],
    });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
    const converted = await ok('POST', `/quotes/${quote.id}/convert`, {});
    const convertedVisit = await createVisit(converted.id, '09');
    assert.equal((await ok('GET', `/visits/${convertedVisit.id}/checklists`)).length, 1);
    const recurring = await createJob('Recurring checklist inspections');
    const schedule = {
      startAt: '2041-03-01T04:30:00Z',
      endAt: '2041-03-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 3,
      assignedUserIds: [field.id],
    };
    const series = await ok('POST', `/jobs/${recurring.id}/recurrence`, schedule);
    assert.equal(series.visits.length, 3);
    const forms = [];
    for (const item of series.visits) forms.push(...(await ok('GET', `/visits/${item.id}/checklists`)));
    assert.equal(forms.length, 3);
    assert.equal(new Set(forms.map((item) => item.id)).size, 3);
    assert.ok(forms.every((item) => item.savedAt === null && Object.keys(item.answers).length === 0));
    await ok('POST', `/jobs/${recurring.id}/recurrence`, schedule);
    assert.equal((await ok('GET', `/jobs/${recurring.id}/checklists`)).instances.length, 3);
  });
  await t.test('valid large definitions cross 100KB and full updates can clear descriptions', async () => {
    const large = templateBody({
      name: 'Large reusable form',
      autoAttachJobs: false,
      autoAttachAssessments: false,
      sections: [
        {
          id: 'large_section',
          title: 'Detailed questions',
          fields: Array.from({ length: 24 }, (_, index) =>
            fieldDefinition(`large_${index}`, 'LONG_TEXT', { description: 'Detailed guidance. '.repeat(260) }),
          ),
        },
      ],
    });
    assert.ok(Buffer.byteLength(JSON.stringify(large)) > 100 * 1024);
    const created = await ok('POST', '/checklist-templates', large);
    const { description: omittedDescription, ...withoutDescription } = large;
    assert.ok(omittedDescription);
    const changed = await ok('PATCH', `/checklist-templates/${created.id}`, {
      ...withoutDescription,
      version: created.version,
    });
    assert.equal(changed.description, null);
    assert.equal((await ok('GET', `/checklist-templates/${created.id}`)).description, null);
  });
});

test('checklist target authorization and partial answer validation', async (t) => {
  await t.test('assignment boundaries apply to list, detail, save, history and PDF', async () => {
    for (const cookie of [colleagueCookie, foreignCookie]) {
      for (const path of [
        `/visits/${visit.id}/checklists`,
        `/checklist-instances/${instance.id}`,
        `/checklist-instances/${instance.id}/history`,
        `/checklist-instances/${instance.id}/pdf`,
      ])
        assert.equal((await api('GET', path, undefined, cookie)).status, 404, path);
      assert.equal(
        (
          await api(
            'POST',
            `/checklist-instances/${instance.id}/save`,
            { version: instance.version, idempotencyKey: randomUUID(), answers: {} },
            cookie,
          )
        ).status,
        404,
      );
    }
    const jobForms = await ok('GET', `/jobs/${job.id}/checklists`, undefined, fieldCookie);
    assert.ok(jobForms.instances.every((item) => item.visitId !== secondVisit.id));
    assert.equal((await api('GET', `/checklist-instances/${instance.id}/pdf`)).status, 409);
  });
  await t.test('invalid typed values and unknown IDs are rejected without advancing saved state', async () => {
    const invalid = [
      { unknown: 'bad' },
      { condition: 'Unknown' },
      { reading: '12' },
      { reading: 1e10 },
      { safe: 'true' },
      { date: '2040-02-30' },
      { name: 'a'.repeat(501) },
      { photos: { assetIds: ['nonexistent'] } },
    ];
    for (const answers of invalid) {
      const r = await api(
        'POST',
        `/checklist-instances/${instance.id}/save`,
        { version: instance.version, idempotencyKey: randomUUID(), answers },
        fieldCookie,
      );
      assert.equal(r.status, 400, JSON.stringify(answers));
    }
    assert.equal((await ok('GET', `/checklist-instances/${instance.id}`)).version, instance.version);
  });
  await t.test('partial saves retain zero and false without inventing required completion', async () => {
    instance = await save(instance, { name: '  ', reading: 0, safe: false, date: '2040-02-29' });
    assert.equal(instance.answers.reading, 0);
    assert.equal(instance.answers.safe, false);
    assert.equal(instance.progress.answeredRequiredCount, 2);
    assert.ok(instance.progress.missingRequired.some((item) => item.fieldId === 'safe'));
    const status = await ok('GET', `/visits/${visit.id}/checklist-status`, undefined, fieldCookie);
    assert.equal(status.complete, false);
  });
});

let photo, signature, completeAnswers;
test('private checklist assets and saved answer history', async (t) => {
  await t.test('pending and cross-field uploads cannot enter saved answers', async () => {
    const pending = await ok(
      'POST',
      `/checklist-instances/${instance.id}/assets`,
      { fieldId: 'photos', fileName: 'pending.png', contentType: 'image/png', size: pixel.length },
      fieldCookie,
    );
    assert.equal((await api('POST', `/checklist-assets/${pending.id}/complete`, undefined, fieldCookie)).status, 400);
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${instance.id}/save`,
          { version: instance.version, idempotencyKey: randomUUID(), answers: { photos: { assetIds: [pending.id] } } },
          fieldCookie,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${instance.id}/assets`,
          { fieldId: 'name', fileName: 'invalid.png', contentType: 'image/png', size: pixel.length },
          fieldCookie,
        )
      ).status,
      400,
    );
    photo = await upload(instance, 'photos');
    signature = await upload(instance, 'signature');
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${instance.id}/save`,
          {
            version: instance.version,
            idempotencyKey: randomUUID(),
            answers: { signature: { assetId: photo.id, signerName: 'Test signer' } },
          },
          fieldCookie,
        )
      ).status,
      400,
    );
    for (const cookie of [colleagueCookie, foreignCookie])
      assert.equal((await api('GET', `/checklist-assets/${photo.id}/download`, undefined, cookie)).status, 404);
  });
  await t.test('file declarations do not bypass byte validation and unsupported codecs fail clearly', async () => {
    const path = `/checklist-instances/${instance.id}/assets`;
    assert.equal(
      (
        await api(
          'POST',
          path,
          { fieldId: 'photos', fileName: 'image.heic', contentType: 'image/heic', size: pixel.length },
          fieldCookie,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          'POST',
          path,
          { fieldId: 'photos', fileName: 'too-big.png', contentType: 'image/png', size: 50_000_000 },
          fieldCookie,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          'POST',
          path,
          { fieldId: 'photos', fileName: '../image.png', contentType: 'image/png', size: pixel.length },
          fieldCookie,
        )
      ).status,
      400,
    );
    const corrupt = await ok(
      'POST',
      path,
      { fieldId: 'photos', fileName: 'corrupt.png', contentType: 'image/png', size: pixel.length },
      fieldCookie,
    );
    assert.equal(
      (
        await fetch(corrupt.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          body: Buffer.alloc(pixel.length, 65),
        })
      ).status,
      200,
    );
    assert.equal((await api('POST', `/checklist-assets/${corrupt.id}/complete`, undefined, fieldCookie)).status, 400);
    const truncated = await ok(
      'POST',
      path,
      { fieldId: 'photos', fileName: 'truncated.png', contentType: 'image/png', size: pixel.length },
      fieldCookie,
    );
    const plausibleHeader = Buffer.from(pixel);
    plausibleHeader.fill(0x41, 33);
    assert.equal(
      (
        await fetch(truncated.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          body: plausibleHeader,
        })
      ).status,
      200,
    );
    assert.equal((await api('POST', `/checklist-assets/${truncated.id}/complete`, undefined, fieldCookie)).status, 400);
    const otherInstance = (await ok('GET', `/visits/${secondVisit.id}/checklists`, undefined, colleagueCookie))[0];
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${otherInstance.id}/save`,
          {
            version: otherInstance.version,
            idempotencyKey: randomUUID(),
            answers: { photos: { assetIds: [photo.id] } },
          },
          colleagueCookie,
        )
      ).status,
      400,
    );
  });
  await t.test('sealed saved bytes cannot be overwritten through the original temporary upload URL', async () => {
    const first = await ok('GET', `/checklist-assets/${photo.id}/download`, undefined, fieldCookie);
    assert.equal(first.expiresInSeconds, 60);
    assert.deepEqual(Buffer.from(await (await fetch(first.url)).arrayBuffer()), pixel);
    await fetch(photo.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.alloc(pixel.length, 0x41),
    });
    const second = await ok('GET', `/checklist-assets/${photo.id}/download`, undefined, fieldCookie);
    assert.deepEqual(Buffer.from(await (await fetch(second.url)).arrayBuffer()), pixel);
    assert.equal((await ok('POST', `/checklist-assets/${photo.id}/complete`, undefined, fieldCookie)).status, 'READY');
  });
  await t.test('decoded JPEG uploads work and the ten-image cap applies across image questions', async () => {
    const countJob = await createJob('Image count verification');
    const countVisit = await ok('POST', `/jobs/${countJob.id}/visits`, {
      startAt: '2042-01-01T04:30:00Z',
      endAt: '2042-01-01T05:30:00Z',
      assignedUserIds: [field.id],
    });
    const entry = (await ok('GET', `/visits/${countVisit.id}/checklists`, undefined, fieldCookie))[0];
    const jpeg = require('jpeg-js').encode({ width: 2, height: 2, data: Buffer.alloc(16, 170) }, 85).data;
    const jpg = await ok(
      'POST',
      `/checklist-instances/${entry.id}/assets`,
      { fieldId: 'photos', fileName: 'decoded.jpg', contentType: 'image/jpeg', size: jpeg.length },
      fieldCookie,
    );
    assert.equal(
      (await fetch(jpg.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg })).status,
      200,
    );
    assert.equal((await ok('POST', `/checklist-assets/${jpg.id}/complete`, undefined, fieldCookie)).status, 'READY');
    const first = [jpg.id],
      second = [];
    for (let index = 0; index < 5; index++) first.push((await upload(entry, 'photos')).id);
    for (let index = 0; index < 5; index++) second.push((await upload(entry, 'extra_photos')).id);
    const rejected = await api(
      'POST',
      `/checklist-instances/${entry.id}/save`,
      {
        version: entry.version,
        idempotencyKey: randomUUID(),
        answers: { photos: { assetIds: first }, extra_photos: { assetIds: second } },
      },
      fieldCookie,
    );
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.message, /ten image/i);
    const accepted = await save(entry, { photos: { assetIds: first }, extra_photos: { assetIds: second.slice(0, 4) } });
    assert.equal(accepted.answers.photos.assetIds.length + accepted.answers.extra_photos.assetIds.length, 10);
    assert.equal((await response('GET', `/checklist-instances/${entry.id}/pdf`)).status, 200);
  });
  await t.test('one complete eight-type response is saved once under concurrent retries', async () => {
    completeAnswers = {
      name: 'Synthetic signer',
      notes: 'Completed inspection\nNo outstanding defects',
      condition: 'Good',
      safe: true,
      reading: 0,
      photos: { assetIds: [photo.id] },
      date: '2040-01-04',
      signature: { assetId: signature.id, signerName: 'Synthetic signer' },
    };
    const body = { version: instance.version, idempotencyKey: randomUUID(), answers: completeAnswers };
    const results = await Promise.all([
      ok('POST', `/checklist-instances/${instance.id}/save`, body, fieldCookie),
      ok('POST', `/checklist-instances/${instance.id}/save`, body, fieldCookie),
    ]);
    assert.equal(results[0].version, results[1].version);
    instance = results[0];
    assert.equal(instance.progress.answeredRequiredCount, 8);
    assert.deepEqual(instance.progress.missingRequired, []);
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${instance.id}/save`,
          { ...body, answers: { name: 'Changed retry' } },
          fieldCookie,
        )
      ).status,
      409,
    );
    const { items: history } = await ok('GET', `/checklist-instances/${instance.id}/history`, undefined, fieldCookie);
    assert.equal(history.length, 2);
    assert.ok(history.some((item) => item.answers.safe === false));
    assert.ok(history.some((item) => item.answers.signature?.signerName === 'Synthetic signer'));
  });
  await t.test('concurrent different edits have one winner and preserve the previous submission', async () => {
    const version = instance.version;
    const edits = await Promise.all(
      ['Device one', 'Device two'].map((notes) =>
        api(
          'POST',
          `/checklist-instances/${instance.id}/save`,
          { version, idempotencyKey: randomUUID(), answers: { ...completeAnswers, notes } },
          fieldCookie,
        ),
      ),
    );
    assert.deepEqual(edits.map((item) => item.status).sort(), [201, 409]);
    instance = await ok('GET', `/checklist-instances/${instance.id}`);
    assert.equal(instance.version, version + 1);
    const { items: history } = await ok('GET', `/checklist-instances/${instance.id}/history`);
    assert.equal(history.length, 3);
    assert.ok(history.some((item) => item.answers.notes === completeAnswers.notes));
  });
});

test('completion warnings, saved PDF and office corrections', async (t) => {
  await t.test('incomplete visit completion requires an explicit override and records its warning', async () => {
    const r = await api('PATCH', `/visits/${oldVisit.id}`, { status: 'COMPLETED' }, fieldCookie);
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'CHECKLIST_INCOMPLETE');
    const completed = await ok(
      'PATCH',
      `/visits/${oldVisit.id}`,
      { status: 'COMPLETED', completeAnyway: true },
      fieldCookie,
    );
    assert.equal(completed.status, 'COMPLETED');
    assert.equal(
      (await ok('PATCH', `/visits/${oldVisit.id}`, { status: 'COMPLETED', completeAnyway: true }, fieldCookie)).id,
      oldVisit.id,
    );
    assert.equal(
      await db.auditLog.count({
        where: { companyId: company.id, action: 'checklist.completion_override', entityId: oldVisit.id },
      }),
      1,
    );
    const forms = await ok('GET', `/visits/${oldVisit.id}/checklists`, undefined, fieldCookie);
    assert.equal(
      (await ok('POST', `/visits/${oldVisit.id}/checklists`, { templateId: template.id }, officeCookie)).id,
      forms[0].id,
    );
    assert.equal(forms[0].progress.answeredRequiredCount, 0);
    assert.equal(forms[0].canEdit, false);
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${forms[0].id}/save`,
          { version: forms[0].version, idempotencyKey: randomUUID(), answers: {} },
          fieldCookie,
        )
      ).status,
      403,
    );
  });
  await t.test('assessment completion uses the same warning and saved response semantics', async () => {
    const r = await api('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED' }, fieldCookie);
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'CHECKLIST_INCOMPLETE');
    assert.equal(
      (await ok('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED', completeAnyway: true }, fieldCookie))
        .status,
      'COMPLETED',
    );
  });
  await t.test(
    'completed forms generate a private real PDF and remain correctable with immutable history',
    async () => {
      assert.equal((await ok('GET', `/visits/${visit.id}/checklist-status`)).complete, true);
      await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' }, fieldCookie);
      const pdf = await response('GET', `/checklist-instances/${instance.id}/pdf`);
      assert.equal(pdf.status, 200);
      assert.match(pdf.headers.get('content-type'), /application\/pdf/);
      assert.match(pdf.headers.get('cache-control'), /no-store/);
      const bytes = Buffer.from(await pdf.arrayBuffer());
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      assert.ok(bytes.length > 1000);
      const previous = instance.version;
      instance = await save(
        instance,
        { ...completeAnswers, notes: 'Office correction after completion' },
        officeCookie,
      );
      assert.equal(instance.version, previous + 1);
      assert.equal((await ok('GET', `/checklist-instances/${instance.id}/history`)).items.length, 4);
      const publicResponse = await response('GET', `/checklist-instances/${instance.id}/pdf`, undefined, null);
      assert.equal(publicResponse.status, 401);
    },
  );
  await t.test('assigned field users can retry completed uploads after the appointment closes', async () => {
    const sealedBefore = await db.checklistAsset.findUniqueOrThrow({ where: { id: photo.id } });
    const auditBefore = await db.auditLog.count({ where: { action: 'checklist.asset_sealed', entityId: photo.id } });
    assert.equal((await ok('POST', `/checklist-assets/${photo.id}/complete`, undefined, fieldCookie)).status, 'READY');
    assert.deepEqual(await db.checklistAsset.findUniqueOrThrow({ where: { id: photo.id } }), sealedBefore);
    assert.equal(
      await db.auditLog.count({ where: { action: 'checklist.asset_sealed', entityId: photo.id } }),
      auditBefore,
    );
    for (const cookie of [colleagueCookie, foreignCookie])
      assert.equal((await api('POST', `/checklist-assets/${photo.id}/complete`, undefined, cookie)).status, 404);
    const pending = await db.checklistAsset.findFirstOrThrow({ where: { instanceId: instance.id, status: 'PENDING' } });
    assert.equal((await api('POST', `/checklist-assets/${pending.id}/complete`, undefined, fieldCookie)).status, 403);
  });
});

test('checklist report and template retirement boundaries', async (t) => {
  await t.test('reports reject field access, foreign templates and invalid ranges', async () => {
    const path = `/checklist-reports?templateId=${template.id}&from=2040-01-01T00:00:00Z&to=2040-02-01T00:00:00Z`;
    assert.equal((await api('GET', path, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', path, undefined, foreignCookie)).status, 404);
    assert.equal(
      (
        await api(
          'GET',
          `/checklist-reports?templateId=${template.id}&from=2040-02-01T00:00:00Z&to=2040-01-01T00:00:00Z`,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          'GET',
          `/checklist-reports?templateId=${template.id}&from=2040-01-01T00:00:00Z&to=2042-01-01T00:00:00Z`,
        )
      ).status,
      400,
    );
  });
  // One column per question, under its current label.
  await t.test(
    'reports use current labels for every revision, keep saved partial assessments and formula-safe CSV',
    async () => {
      revisedInstance = await save(revisedInstance, {
        name: '=SUM(1,2)',
        notes: 'Line one, "quoted"\nLine two',
        reading: 0,
      });
      const assessmentForm = (await ok('GET', `/assessments/${assessment.id}/checklists`))[0];
      await save(assessmentForm, { name: 'Saved assessment response' }, officeCookie);
      const query = `templateId=${template.id}&from=2040-01-01T00:00:00Z&to=2040-02-01T00:00:00Z`;
      const report = await ok('GET', `/checklist-reports?${query}`, undefined, officeCookie);
      assert.equal(report.rows.length, 3);
      const named = report.columns.filter((column) => column.fieldId === 'name');
      assert.deepEqual(named, [
        { fieldId: 'name', label: 'Renamed client question', type: named[0].type, revisionVersion: 2, removed: false },
      ]);
      assert.equal(
        new Set(report.columns.map((column) => column.fieldId)).size,
        report.columns.length,
        'one column per question',
      );
      assert.ok(report.columns.every((column) => column.removed === false));
      assert.ok(new Set(report.rows.map((row) => row.revisionVersion)).size === 2, 'rows from both revisions');
      assert.ok(
        report.rows.some((row) => row.revisionVersion === 1 && typeof row.answers.name === 'string'),
        'an answer saved under the old label is in the current column',
      );
      assert.ok(
        report.rows.some((row) => row.targetType === 'ASSESSMENT' && row.answers.name === 'Saved assessment response'),
      );
      assert.equal(
        report.rows.find((row) => row.instanceId === instance.id).answers.notes,
        'Office correction after completion',
      );
      // Columns: the client's first email and phone and the service address (the job has no property yet), never emailed.
      const reportRow = report.rows.find((row) => row.instanceId === instance.id);
      assert.deepEqual(
        [reportRow.clientEmail, reportRow.clientPhone, reportRow.serviceAddress, reportRow.lastEmail],
        [client.email, null, null, null],
      );
      const csv = await response('GET', `/checklist-reports/csv?${query}`);
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      const text = await csv.text();
      assert.ok(text.includes('"\'=SUM(1,2)"'));
      assert.ok(text.includes('"Line one, ""quoted""\nLine two"'));
      const header = text.slice(1).split('\r\n')[0];
      assert.ok(
        header.includes('"Renamed client question"') && !header.includes('revision') && !header.includes('"name"'),
        header,
      );
      assert.ok(!text.includes(photo.id), 'CSV must not expose private asset identifiers');
      // Chosen questions in the order asked; an unknown one is refused.
      const chosen = await response('GET', `/checklist-reports/csv?${query}&columns=reading,name`);
      assert.equal(chosen.status, 200);
      const chosenText = Buffer.from(await chosen.arrayBuffer()).toString('utf8');
      assert.equal(
        chosenText.slice(1).split('\r\n')[0],
        '"Instance","Source","Client","Client email","Client phone","Service address","Scheduled","Saved","Saved by","Last emailed","reading","Renamed client question"',
      );
      assert.equal(chosenText.slice(1).split('\r\n').filter(Boolean).length, 4, 'every row still exported');
      assert.equal((await api('GET', `/checklist-reports/csv?${query}&columns=name,missing`)).status, 400);
      const boundary = await ok(
        'GET',
        `/checklist-reports?templateId=${template.id}&from=2040-01-04T04:30:00Z&to=2040-01-06T04:30:00Z`,
      );
      assert.deepEqual(
        boundary.rows.map((row) => row.instanceId),
        [instance.id],
      );
    },
  );
  await t.test('the report is emailed as a CSV only to the person who asks', async () => {
    const body = { templateId: template.id, from: '2040-01-01T00:00:00Z', to: '2040-02-01T00:00:00Z' };
    assert.equal((await api('POST', '/checklist-reports/email', body, fieldCookie)).status, 403);
    // Refused before the input is read (the CSV route once answered a field user 400).
    assert.equal((await api('POST', '/checklist-reports/email', {}, fieldCookie)).status, 403);
    assert.equal((await api('GET', '/checklist-reports/csv', undefined, fieldCookie)).status, 403);
    assert.equal((await api('POST', '/checklist-reports/email', body, foreignCookie)).status, 404);
    assert.equal(
      (await api('POST', '/checklist-reports/email', { ...body, to: '2039-12-01T00:00:00Z' }, officeCookie)).status,
      400,
    );
    assert.equal(
      (
        await api(
          'POST',
          '/checklist-reports/email',
          { ...body, recipient: 'someone-else@example.invalid' },
          officeCookie,
        )
      ).status,
      400,
    );
    const before = await db.outboxEvent.count({
      where: { companyId: company.id, type: 'checklist.report_email_requested' },
    });
    const sent = await api('POST', '/checklist-reports/email', body, officeCookie);
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    assert.deepEqual({ to: sent.data.to, rows: sent.data.rows }, { to: office.email, rows: 3 });
    assert.equal(
      await db.outboxEvent.count({ where: { companyId: company.id, type: 'checklist.report_email_requested' } }),
      before + 1,
    );
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: sent.data.outboxId } });
    assert.equal(event.payload.userId, office.id);
    assert.deepEqual(
      [event.payload.fromDay, event.payload.throughDay],
      ['2040-01-01', '2040-02-01'],
      'company-local days of [from, to) in Asia/Kolkata',
    );
    assert.match(event.payload.fileName, /^checklist-report-revised-inspection-[a-z0-9-]+\.csv$/);
    assert.equal(
      event.payload.csv,
      await (
        await response(
          'GET',
          `/checklist-reports/csv?templateId=${template.id}&from=${body.from}&to=${body.to}`,
          undefined,
          officeCookie,
        )
      )
        .arrayBuffer()
        .then((bytes) => Buffer.from(bytes).toString('utf8')),
      'the same CSV as the download (byte-order mark included)',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'checklist.report_emailed', entityId: template.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(audit.metadata.outboxId, event.id);
    assert.ok(!JSON.stringify(audit.metadata).includes('Renamed client question'), 'the audit keeps no report content');
    assert.equal(
      (await api('POST', '/checklist-reports/email', { ...body, columns: 'name,missing' }, officeCookie)).status,
      400,
    );
    const narrowed = await api('POST', '/checklist-reports/email', { ...body, columns: 'name' }, officeCookie);
    assert.equal(narrowed.status, 202, JSON.stringify(narrowed.data));
    const narrowedEvent = await db.outboxEvent.findUniqueOrThrow({ where: { id: narrowed.data.outboxId } });
    assert.equal(
      narrowedEvent.payload.csv.slice(1).split('\r\n')[0],
      '"Instance","Source","Client","Client email","Client phone","Service address","Scheduled","Saved","Saved by","Last emailed","Renamed client question"',
    );
    assert.equal(
      (
        await db.auditLog.findFirstOrThrow({
          where: { action: 'checklist.report_emailed', entityId: template.id },
          orderBy: { createdAt: 'desc' },
        })
      ).metadata.questions,
      1,
    );

    const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
    const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
    const adapter = new LocalMailAdapter();
    assert.equal(adapter.config.enabled, true, 'Integration process must use local Mailpit');
    const worker = new CommunicationsService(db, adapter, {
      async pdfForDelivery() {
        throw new Error('no PDF for a report email');
      },
    });
    let saved;
    for (let count = 0; count < 100; count++) {
      const pending = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      await worker.runOnce(new Date(Math.max(Date.now(), pending.availableAt.getTime())), event.id);
      saved = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      if (['DELIVERED_LOCAL', 'FAILED', 'NEEDS_CONFIGURATION'].includes(saved.status)) break;
      await delay(50);
    }
    await worker.onModuleDestroy();
    assert.equal(saved.status, 'DELIVERED_LOCAL', JSON.stringify(saved));
    const mailbox = await (await fetch('http://127.0.0.1:58025/api/v1/messages?limit=500')).json();
    const matching = mailbox.messages.filter(
      (message) => message.MessageID === `outbox-${event.id}@open-fieldwork.invalid`,
    );
    assert.equal(matching.length, 1);
    const message = await (await fetch(`http://127.0.0.1:58025/api/v1/message/${matching[0].ID}`)).json();
    assert.deepEqual(
      message.To.map((recipient) => recipient.Address),
      [office.email],
    );
    assert.match(message.Subject, /Checklist report: Revised inspection/);
    assert.match(message.Text, /3 saved responses, appointments from 2040-01-01 through 2040-02-01/);
    assert.equal(message.Attachments.length, 1);
    assert.equal(message.Attachments[0].ContentType, 'text/csv');
    assert.equal(message.Attachments[0].FileName, event.payload.fileName);
    assert.equal(
      message.Attachments[0].Checksums.SHA256,
      createHash('sha256').update(Buffer.from(event.payload.csv, 'utf8')).digest('hex'),
    );
  });
  await t.test('deactivation retains saved history and existing bindings while stopping new defaults', async () => {
    template = await ok('PATCH', `/checklist-templates/${template.id}`, {
      ...templateBody({ name: template.name, active: false }),
      version: template.version,
    });
    assert.equal(template.active, false);
    assert.ok(!(await ok('GET', '/checklist-templates')).some((item) => item.id === template.id));
    assert.ok((await ok('GET', '/checklist-templates?includeInactive=true')).some((item) => item.id === template.id));
    const repeated = await ok('POST', `/jobs/${job.id}/checklists`, { templateId: template.id }, officeCookie);
    assert.equal(repeated.bindings.filter((item) => item.templateId === template.id).length, 1);
    assert.equal((await ok('GET', `/checklist-instances/${instance.id}`)).savedAt, instance.savedAt);
    assert.equal((await ok('GET', `/checklist-instances/${instance.id}/history`)).items.length, 4);
    const unaffected = await createJob('Job after default template retirement');
    const newVisit = await createVisit(unaffected.id, '10');
    assert.deepEqual(await ok('GET', `/visits/${newVisit.id}/checklists`), []);
    assert.ok(
      [400, 404, 409].includes(
        (await api('POST', `/visits/${newVisit.id}/checklists`, { templateId: template.id })).status,
      ),
    );
    const boundVisit = await createVisit(job.id, '11');
    assert.equal(
      (await ok('GET', `/visits/${boundVisit.id}/checklists`))[0].templateRevisionId,
      instance.templateRevisionId,
    );
  });
});

test('checklist emails pin saved submissions and capture actual PDF attachments locally', async (t) => {
  let queued, originalPdf, pinnedContext, property;
  await t.test('queue requires office permission and retries retain one saved submission', async () => {
    property = await ok('POST', `/clients/${client.id}/properties`, {
      name: 'Original inspection site',
      address: '1 Original Test Street',
      city: 'Original City',
      postalCode: '000001',
    });
    await db.job.update({ where: { id: job.id }, data: { propertyId: property.id } });
    originalPdf = Buffer.from(await (await response('GET', `/checklist-instances/${instance.id}/pdf`)).arrayBuffer());
    assert.equal(originalPdf.subarray(0, 5).toString(), '%PDF-');
    const body = {
      recipient: `checklist-recipient-${suffix}@example.invalid`,
      emailSubject: 'Saved inspection',
      message: 'Synthetic local test only.',
      idempotencyKey: randomUUID(),
    };
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${instance.id}/email`,
          { ...body, emailSubject: 'Inspection\r\nUnexpected header' },
          officeCookie,
        )
      ).status,
      400,
    );
    assert.equal((await api('POST', `/checklist-instances/${instance.id}/email`, body, fieldCookie)).status, 403);
    assert.equal((await api('POST', `/checklist-instances/${instance.id}/email`, body, foreignCookie)).status, 404);
    queued = await ok('POST', `/checklist-instances/${instance.id}/email`, body, officeCookie);
    const retry = await ok('POST', `/checklist-instances/${instance.id}/email`, body, officeCookie);
    assert.equal(queued.outboxId, retry.outboxId);
    assert.equal(queued.submissionId, retry.submissionId);
    assert.equal(queued.delivery, 'QUEUED');
    assert.equal(
      (
        await api(
          'POST',
          `/checklist-instances/${instance.id}/email`,
          { ...body, message: 'Changed retry' },
          officeCookie,
        )
      ).status,
      409,
    );
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.outboxId } });
    assert.equal(event.status, 'PENDING', 'HTTP test server has background mail disabled');
    const queuedRow = (
      await ok('GET', `/checklist-reports?templateId=${template.id}&from=2040-01-01T00:00:00Z&to=2040-02-01T00:00:00Z`)
    ).rows.find((row) => row.instanceId === instance.id);
    assert.equal(queuedRow.lastEmail, null, 'a queued email is not counted as emailed');
    assert.equal(queuedRow.serviceAddress, '1 Original Test Street, Original City, 000001');
    assert.equal(event.payload.submissionId, queued.submissionId);
    pinnedContext = event.payload.renderContext;
    assert.equal(pinnedContext.company.name, company.name);
    assert.equal(pinnedContext.target.clientName, client.name);
    assert.equal(pinnedContext.target.serviceAddress, '1 Original Test Street, Original City, 000001');
    assert.equal(pinnedContext.target.scheduledAtISO, new Date(visit.startAt).toISOString());
    assert.equal(pinnedContext.savedBy, office.name);
    instance = await save(
      instance,
      { ...completeAnswers, notes: 'Changed after the original email was queued' },
      officeCookie,
    );
    const pinned = await db.checklistSubmission.findUniqueOrThrow({ where: { id: queued.submissionId } });
    assert.equal(pinned.answers.notes, 'Office correction after completion');
    assert.notEqual(pinned.version, instance.version);
  });
  await t.test(
    'queued document context stays pinned after company client property schedule and author edits',
    async () => {
      await db.company.update({
        where: { id: company.id },
        data: {
          name: 'Later Company Name',
          email: 'later-company@example.invalid',
          address: 'Later company address',
          timeZone: 'America/New_York',
        },
      });
      await db.client.update({ where: { id: client.id }, data: { name: 'Later Client Name' } });
      await db.property.update({
        where: { id: property.id },
        data: { address: '2 Later Test Street', city: 'Later City', postalCode: '999999' },
      });
      await db.visit.update({
        where: { id: visit.id },
        data: { startAt: new Date('2044-06-02T04:30:00Z'), endAt: new Date('2044-06-02T05:30:00Z') },
      });
      await db.user.update({ where: { id: office.id }, data: { name: 'Later Author Name' } });
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.outboxId } });
      assert.deepEqual(event.payload.renderContext, pinnedContext);
    },
  );
  await t.test(
    'the real sandbox worker renders the pinned version and Mailpit retains matching attachment bytes',
    async () => {
      const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
      const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
      const { ChecklistsService } = require('../../apps/api/dist/checklists/checklists.service.js');
      const { ChecklistAssetsService } = require('../../apps/api/dist/checklists/checklist-assets.service.js');
      const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
      const forms = new ChecklistsService(db, new ChecklistAssetsService(db, new StorageService()));
      let rendered;
      const pinnedRenderer = {
        async pdfForDelivery(companyId, instanceId, submissionId, renderContext) {
          if (instanceId === instance.id)
            assert.deepEqual([companyId, instanceId, submissionId], [company.id, instance.id, queued.submissionId]);
          if (instanceId === instance.id) assert.deepEqual(renderContext, pinnedContext);
          const output = await forms.pdfForDelivery(companyId, instanceId, submissionId, renderContext);
          if (instanceId === instance.id) rendered = output;
          return output;
        },
      };
      const adapter = new LocalMailAdapter();
      assert.equal(adapter.config.enabled, true, 'Integration process must use local Mailpit');
      const worker = new CommunicationsService(db, adapter, pinnedRenderer);
      let saved;
      for (let count = 0; count < 100; count++) {
        // Claim this event itself: other suites' queued sends in the shared test database must not crowd it out.
        const pending = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.outboxId } });
        await worker.runOnce(new Date(Math.max(Date.now(), pending.availableAt.getTime())), queued.outboxId);
        saved = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.outboxId } });
        if (saved.status === 'DELIVERED_LOCAL') break;
        if (saved.status === 'FAILED' || saved.status === 'NEEDS_CONFIGURATION') break;
        await delay(50);
      }
      await worker.onModuleDestroy();
      assert.equal(saved.status, 'DELIVERED_LOCAL', JSON.stringify(saved));
      assert.equal(saved.attempts, 1);
      assert.ok(rendered?.buffer.length > 1000);
      assert.deepEqual(
        rendered.buffer,
        originalPdf,
        'Queued PDF retains its exact earlier answers and rendering context after unrelated edits',
      );
      const mailbox = await (await fetch('http://127.0.0.1:58025/api/v1/messages?limit=500')).json();
      const matching = mailbox.messages.filter(
        (message) => message.MessageID === `outbox-${queued.outboxId}@open-fieldwork.invalid`,
      );
      assert.equal(matching.length, 1);
      const message = await (await fetch(`http://127.0.0.1:58025/api/v1/message/${matching[0].ID}`)).json();
      assert.deepEqual(
        message.To.map((recipient) => recipient.Address),
        [`checklist-recipient-${suffix}@example.invalid`],
      );
      assert.match(message.Subject, /Local sandbox/);
      assert.match(message.Text, /Synthetic local test only/);
      assert.equal(message.Attachments.length, 1);
      assert.equal(message.Attachments[0].ContentType, 'application/pdf');
      assert.equal(message.Attachments[0].Size, rendered.buffer.length);
      assert.equal(message.Attachments[0].Checksums.SHA256, createHash('sha256').update(rendered.buffer).digest('hex'));
      assert.match(message.Attachments[0].FileName, /\.pdf$/);
      // The captured email is the form's last email, marked as a local capture in the CSV.
      const emailedRow = (
        await ok(
          'GET',
          `/checklist-reports?templateId=${template.id}&from=2044-06-01T00:00:00Z&to=2044-07-01T00:00:00Z`,
        )
      ).rows.find((row) => row.instanceId === instance.id);
      assert.equal(
        emailedRow.serviceAddress,
        '2 Later Test Street, Later City, 999999',
        'the report shows the current address; the pinned PDF keeps the original',
      );
      assert.deepEqual(emailedRow.lastEmail, { at: saved.processedAt.toISOString(), local: true });
      const emailedCsv = Buffer.from(
        await (
          await response(
            'GET',
            `/checklist-reports/csv?templateId=${template.id}&from=2044-06-01T00:00:00Z&to=2044-07-01T00:00:00Z&columns=name`,
          )
        ).arrayBuffer(),
      ).toString('utf8');
      assert.ok(emailedCsv.includes(`"${saved.processedAt.toISOString()} (local test mailbox)"`), emailedCsv);
    },
  );
});
