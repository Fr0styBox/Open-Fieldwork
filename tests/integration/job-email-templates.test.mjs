import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Job-email-templates-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker,
  client,
  job,
  visit,
  treatment;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
  );
  return result.data;
}
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
async function deliver(outboxId) {
  const before = delivered.length;
  await worker.runOnce(new Date(Date.now() + 1000), outboxId);
  return {
    message: delivered.length > before ? delivered.at(-1) : null,
    event: await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } }),
  };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Job email templates ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Job email templates isolation ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-jet-${suffix}@example.invalid`,
      },
    });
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
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Job email templates API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job email templates API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  client = await ok('POST', '/clients', { name: `Mira Shah ${suffix}`, email: `mira-jet-${suffix}@example.invalid` });
  const property = await ok('POST', `/clients/${client.id}/properties`, {
    name: 'Home',
    address: '7 Synthetic Road',
    city: 'Pune',
  });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Spring spray ${suffix}`,
    lineItems: [{ name: 'Spray', quantity: 1, unitPriceCents: 5000 }],
  });
  visit = await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2040-01-10T04:30:00.000Z',
    endAt: '2040-01-10T05:30:00.000Z',
    assignedUserIds: [users.field.id],
  });
  await ok('PUT', '/chemical-tracking', {
    enabled: true,
    companyLicenseNo: 'CO-1',
    applicators: [{ userId: users.field.id, licenseNo: 'APP-7' }],
  });
  const neem = await ok('POST', '/chemicals', { name: 'Neem oil', registrationNo: 'REG-9', defaultPest: 'Aphids' });
  treatment = await ok('POST', '/chemical-treatments', {
    clientId: client.id,
    propertyId: property.id,
    jobId: job.id,
    applicatorId: users.field.id,
    appliedOn: '2026-10-18',
    startTime: '09:00',
    endTime: '09:45',
    items: [{ chemicalId: neem.id, concentration: '0.5%' }],
    targetedPest: 'Aphids',
    totalApplied: '2',
    units: 'litres',
    windDirection: 'NE',
    temperature: '24 C',
    notes: 'Kept off the vegetable bed.',
  });
});
after(async () => {
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('checklist and chemical treatment record emails with company templates', async (t) => {
  await t.test(
    'a treatment record is emailed with the built-in template, the record below it, and listed with the client',
    async () => {
      assert.equal(
        treatment.client.email,
        `mira-jet-${suffix}@example.invalid`,
        "the client's address fills the recipient",
      );
      const preview = await ok(
        'POST',
        '/email-templates/preview',
        { kind: 'CHEMICAL_TREATMENT', documentId: treatment.id },
        cookies.office,
      );
      assert.deepEqual(preview, {
        subject: `Chemical treatment record from Job email templates ${suffix}`,
        body: `Hi Mira Shah ${suffix},\n\nHere is the record of the chemical treatment on 18 October 2026.`,
      });
      const queued = await ok(
        'POST',
        `/chemical-treatments/${treatment.id}/email`,
        { recipient: client.email },
        cookies.office,
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'chemical_treatment.emailed', entityId: treatment.id },
      });
      assert.deepEqual(
        [audit.metadata.recipient, audit.metadata.outboxId, audit.metadata.messageChanged],
        [client.email, queued.outboxId, false],
      );
      const { message } = await deliver(queued.outboxId);
      assert.deepEqual([message.to, message.subject], [[client.email], preview.subject]);
      assert.equal(
        message.text,
        [
          preview.body,
          '',
          'Chemical treatment record',
          'Date: 18 October 2026, 09:00–09:45',
          `Client: Mira Shah ${suffix}`,
          'Service address: Home, 7 Synthetic Road',
          `Job: #${job.number} Spring spray ${suffix}`,
          `Applicator: field ${suffix} (license APP-7)`,
          'Company license: CO-1',
          'Targeted pest: Aphids',
          'Total applied: 2 litres',
          'Wind direction: NE',
          'Temperature: 24 C',
          'Notes: Kept off the vegetable bed.',
          'Chemicals:',
          '- Neem oil (registration REG-9) 0.5%',
        ].join('\n'),
      );
      const listed = (await ok('GET', `/clients/${client.id}/communications`)).items.find(
        (item) => item.type === 'chemical_treatment.email_requested',
      );
      assert.ok(listed, "with the client's communications");
      assert.deepEqual([listed.reference.kind, listed.reference.id], ['JOB', job.id]);
    },
  );

  await t.test(
    'a changed message or a saved template opens the email; another address is not a client communication',
    async () => {
      const changed = { subject: 'Your spray record', body: 'Hello Mira, the record is below.' };
      const queued = await ok('POST', `/chemical-treatments/${treatment.id}/email`, {
        recipient: `neighbour-${suffix}@example.invalid`,
        message: changed,
      });
      const { message } = await deliver(queued.outboxId);
      assert.deepEqual(
        [message.to, message.subject, message.text.split('\n\n')[0]],
        [[`neighbour-${suffix}@example.invalid`], 'Your spray record', 'Hello Mira, the record is below.'],
      );
      const listed = (await ok('GET', `/clients/${client.id}/communications`)).items.filter(
        (item) => item.type === 'chemical_treatment.email_requested',
      );
      assert.equal(listed.length, 1, "only the email to the client's own address is listed");
      await ok('PUT', '/email-templates/CHEMICAL_TREATMENT', {
        subject: '{{company_name}}: treatment of {{treatment_date}}',
        body: 'Dear {{client_name}}, here is your record.',
      });
      assert.equal(
        (await api('PUT', '/email-templates/CHEMICAL_TREATMENT', { subject: 'About {{checklist_name}}', body: 'x' }))
          .status,
        400,
        "another kind's variable",
      );
      const next = await deliver(
        (await ok('POST', `/chemical-treatments/${treatment.id}/email`, { recipient: client.email })).outboxId,
      );
      assert.equal(next.message.subject, `Job email templates ${suffix}: treatment of 18 October 2026`);
      assert.match(
        next.message.text,
        new RegExp(`^Dear Mira Shah ${suffix}, here is your record\\.\\n\\nChemical treatment record\\n`),
      );
    },
  );

  await t.test('who may email a record, and a record removed before it goes out', async () => {
    for (const [cookie, status, label] of [
      [cookies.field, 403, 'field users'],
      [cookies.outsider, 404, 'another company'],
    ])
      assert.equal(
        (await api('POST', `/chemical-treatments/${treatment.id}/email`, { recipient: client.email }, cookie)).status,
        status,
        label,
      );
    const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: { ...manager, clientCommunications: false },
    });
    assert.equal(
      (await api('POST', `/chemical-treatments/${treatment.id}/email`, { recipient: client.email }, cookies.office))
        .status,
      403,
      'without Client communications',
    );
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    for (const body of [
      { recipient: 'nope' },
      { recipient: client.email, cc: 'x@example.invalid' },
      { recipient: client.email, message: { subject: 'Two\nlines', body: 'x' } },
    ])
      assert.equal(
        (await api('POST', `/chemical-treatments/${treatment.id}/email`, body)).status,
        400,
        JSON.stringify(body),
      );
    const queued = await ok('POST', `/chemical-treatments/${treatment.id}/email`, { recipient: client.email });
    await ok('DELETE', `/chemical-treatments/${treatment.id}`, {});
    const { message, event } = await deliver(queued.outboxId);
    assert.equal(message, null);
    assert.deepEqual([event.status, event.lastError], ['NEEDS_CONFIGURATION', 'TREATMENT_NOT_FOUND']);
    assert.equal(
      (await api('POST', `/chemical-treatments/${treatment.id}/email`, { recipient: client.email })).status,
      404,
      'a removed record',
    );
    assert.equal(
      (await api('POST', '/email-templates/preview', { kind: 'CHEMICAL_TREATMENT', documentId: treatment.id })).status,
      404,
    );
  });

  await t.test(
    'the checklist email starts from the company template; the built-in one keeps the earlier wording',
    async () => {
      const template = await ok('POST', '/checklist-templates', {
        name: `Site check ${suffix}`,
        description: 'Synthetic',
        autoAttachJobs: false,
        autoAttachAssessments: false,
        sections: [
          { id: 'main', title: 'Main', fields: [{ id: 'note', type: 'SHORT_TEXT', label: 'Note', required: false }] },
        ],
      });
      await ok('POST', `/jobs/${job.id}/checklists`, { templateId: template.id });
      const [instance] = await ok('GET', `/visits/${visit.id}/checklists`);
      await ok('POST', `/checklist-instances/${instance.id}/save`, {
        version: instance.version,
        idempotencyKey: randomUUID(),
        answers: { note: 'All clear' },
      });
      assert.deepEqual(await ok('POST', '/email-templates/preview', { kind: 'CHECKLIST', documentId: instance.id }), {
        subject: `Site check ${suffix}`,
        body: 'Your saved checklist is attached.',
      });
      assert.equal(
        (
          await api(
            'POST',
            '/email-templates/preview',
            { kind: 'CHECKLIST', documentId: instance.id },
            cookies.outsider,
          )
        ).status,
        404,
        "another company's form",
      );
      const first = await ok('POST', `/checklist-instances/${instance.id}/email`, {
        recipient: client.email,
        idempotencyKey: randomUUID(),
      });
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: first.outboxId } });
      assert.deepEqual(
        [event.payload.subject, event.payload.message],
        [`Site check ${suffix}`, 'Your saved checklist is attached.'],
        'the same subject and message as before the template change',
      );
      await ok('PUT', '/email-templates/CHECKLIST', {
        subject: '{{checklist_name}} for {{client_name}}',
        body: 'Hi {{client_name}}, {{company_name}} attached your {{checklist_name}}.',
      });
      const second = await ok('POST', `/checklist-instances/${instance.id}/email`, {
        recipient: client.email,
        idempotencyKey: randomUUID(),
      });
      const filled = await db.outboxEvent.findUniqueOrThrow({ where: { id: second.outboxId } });
      assert.deepEqual(
        [filled.payload.subject, filled.payload.message],
        [
          `Site check ${suffix} for Mira Shah ${suffix}`,
          `Hi Mira Shah ${suffix}, Job email templates ${suffix} attached your Site check ${suffix}.`,
        ],
      );
      const own = await ok('POST', `/checklist-instances/${instance.id}/email`, {
        recipient: client.email,
        emailSubject: 'Typed subject',
        message: 'Typed message',
        idempotencyKey: randomUUID(),
      });
      const typed = await db.outboxEvent.findUniqueOrThrow({ where: { id: own.outboxId } });
      assert.deepEqual(
        [typed.payload.subject, typed.payload.message],
        ['Typed subject', 'Typed message'],
        'what the sender wrote wins',
      );
    },
  );
});
