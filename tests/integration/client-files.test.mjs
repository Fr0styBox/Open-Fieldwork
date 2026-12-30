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
const password = `Client-files-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  clients = {},
  records = {};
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
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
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
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
async function put(url, type, body) {
  const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': type }, body });
  assert.equal(response.status, 200);
}
async function clientFile(clientId, fileName, type, body, cookie = cookies.admin) {
  const intent = await ok(
    'POST',
    `/clients/${clientId}/attachments`,
    { fileName, contentType: type, size: body.length },
    cookie,
  );
  await put(intent.uploadUrl, type, body);
  assert.deepEqual(await ok('POST', `/attachments/${intent.id}/complete`, {}, cookie), {
    id: intent.id,
    status: 'READY',
  });
  return intent;
}
async function checklistImage(instance, fieldId) {
  const asset = await ok('POST', `/checklist-instances/${instance.id}/assets`, {
    fieldId,
    fileName: `${fieldId}-${randomUUID().slice(0, 4)}.png`,
    contentType: 'image/png',
    size: pixel.length,
  });
  await put(asset.uploadUrl, 'image/png', pixel);
  assert.equal((await ok('POST', `/checklist-assets/${asset.id}/complete`, {})).status, 'READY');
  return asset;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Client files verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('cf-admin', 'ADMIN'),
    office: await user('cf-office', 'OFFICE'),
    viewer: await user('cf-viewer', 'OFFICE'),
    reader: await user('cf-reader', 'OFFICE'),
    nofiles: await user('cf-nofiles', 'OFFICE'),
    field: await user('cf-field', 'FIELD'),
    foreign: await user('cf-foreign', 'ADMIN', other.id),
  };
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
    if (server.exitCode !== null) throw new Error(`Client files API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client files API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  // A view-only seat with the switch on, and a crew lead with it off.
  await ok('PUT', `/users/${users.reader.id}/permissions`, {
    permissions: {
      clients: 'VIEW',
      requests: 'VIEW',
      quotes: 'VIEW',
      jobs: 'VIEW',
      invoices: 'VIEW',
      schedule: 'VIEW_ALL',
      timesheets: 'OWN',
      showPricing: true,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
      filesAndMedia: true,
    },
  });
  await ok('PUT', `/users/${users.nofiles.id}/permissions`, {
    permissions: {
      clients: 'EDIT',
      requests: 'EDIT',
      quotes: 'EDIT',
      jobs: 'EDIT',
      invoices: 'EDIT',
      schedule: 'EDIT_ALL',
      timesheets: 'ALL',
      showPricing: true,
      payments: true,
      jobCosting: false,
      reports: false,
      clientCommunications: true,
      filesAndMedia: false,
    },
  });
  clients.main = await ok('POST', '/clients', {
    name: `Files client ${suffix}`,
    email: `cf-main-${suffix}@example.invalid`,
  });
  records.property = await ok('POST', `/clients/${clients.main.id}/properties`, {
    name: 'Main house',
    address: '12 Lake Road',
    city: 'Pune',
    postalCode: '411001',
  });
  clients.empty = await ok('POST', '/clients', { name: `Fileless client ${suffix}` });
  clients.neighbour = await ok('POST', '/clients', { name: `Neighbour ${suffix}` });
  clients.foreign = await db.client.create({ data: { companyId: other.id, name: `Foreign client ${suffix}` } });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// docs/features/client-lifecycle.md.
test('clients: files and media', async (t) => {
  await t.test(
    'office users add files to a client through a private upload, and only completed files are listed',
    async () => {
      records.survey = await clientFile(clients.main.id, 'site-survey.pdf', 'application/pdf', pdf, cookies.office);
      const pending = await ok(
        'POST',
        `/clients/${clients.main.id}/attachments`,
        { fileName: 'never-sent.png', contentType: 'image/png', size: pixel.length },
        cookies.office,
      );
      assert.equal(
        (await api('POST', `/attachments/${pending.id}/complete`, {}, cookies.office)).status,
        400,
        'nothing was uploaded',
      );
      const stored = await db.attachment.findUniqueOrThrow({ where: { id: records.survey.id } });
      assert.deepEqual(
        [
          stored.clientId,
          stored.jobId,
          stored.status,
          stored.uploadedById,
          stored.objectKey.startsWith(`${company.id}/clients/${clients.main.id}/`),
        ],
        [clients.main.id, null, 'READY', users.office.id, true],
      );
      const listed = await ok('GET', `/clients/${clients.main.id}/files`, undefined, cookies.office);
      assert.deepEqual(
        listed.items.map((file) => [
          file.fileName,
          file.kind,
          file.source.kind,
          file.addedBy,
          file.property,
          file.downloadPath,
        ]),
        [['site-survey.pdf', 'ATTACHMENT', 'CLIENT', 'cf-office', null, `attachments/${records.survey.id}/download`]],
      );
      assert.equal(listed.hasMore, false);
    },
  );

  await t.test('client files open inline or download, for office users and administrators only', async () => {
    const saved = await ok('GET', `/attachments/${records.survey.id}/download`, undefined, cookies.reader);
    const inline = await ok('GET', `/attachments/${records.survey.id}/download?inline=1`, undefined, cookies.reader);
    assert.match(
      decodeURIComponent(new URL(saved.url).searchParams.get('response-content-disposition')),
      /^attachment; filename\*=UTF-8''site-survey\.pdf$/,
    );
    assert.match(decodeURIComponent(new URL(inline.url).searchParams.get('response-content-disposition')), /^inline; /);
    const body = await fetch(inline.url);
    assert.deepEqual([body.status, Buffer.from(await body.arrayBuffer()).equals(pdf)], [200, true]);
    assert.equal(
      (await api('GET', `/attachments/${records.survey.id}/download`, undefined, cookies.field)).status,
      403,
    );
    assert.equal(
      (await api('GET', `/attachments/${records.survey.id}/download`, undefined, cookies.foreign)).status,
      404,
    );
    assert.equal(
      (await api('GET', `/clients/${clients.main.id}/files`, undefined, cookies.reader)).status,
      200,
      'viewing clients with Files and media is enough',
    );
    assert.equal((await api('GET', `/clients/${clients.main.id}/files`, undefined, cookies.field)).status, 403);
    assert.equal((await api('GET', `/clients/${clients.foreign.id}/files`)).status, 404);
    assert.equal((await api('GET', '/clients/missing-client/files')).status, 404);
  });

  await t.test('adding a client file needs client editing, a known client and a supported file', async () => {
    const body = { fileName: 'plan.pdf', contentType: 'application/pdf', size: 100 };
    assert.equal((await api('POST', `/clients/${clients.main.id}/attachments`, body, cookies.viewer)).status, 403);
    assert.equal((await api('POST', `/clients/${clients.main.id}/attachments`, body, cookies.field)).status, 403);
    assert.equal((await api('POST', `/clients/${clients.foreign.id}/attachments`, body)).status, 404);
    assert.deepEqual(
      await Promise.all(
        [
          { ...body, contentType: 'text/plain' },
          { ...body, size: 500_000_001 },
          { ...body, fileName: '../plan.pdf' },
          { ...body, idempotencyKey: 'offline-key-1' },
        ].map(async (input) => (await api('POST', `/clients/${clients.main.id}/attachments`, input)).status),
      ),
      [400, 400, 400, 400],
    );
    const pending = await ok('POST', `/clients/${clients.main.id}/attachments`, body);
    assert.equal(
      (await api('POST', `/attachments/${pending.id}/complete`, {}, cookies.viewer)).status,
      403,
      'completing needs client editing too',
    );
  });

  await t.test(
    'job files and checklist images in the latest saved answers join the gallery with their source and property',
    async () => {
      records.job = await ok('POST', '/jobs', {
        clientId: clients.main.id,
        propertyId: records.property.id,
        title: `Roof repair ${suffix}`,
        lineItems: [{ name: 'Repair', quantity: 1, unitPriceCents: 5000 }],
      });
      const jobFile = await ok('POST', `/jobs/${records.job.id}/attachments`, {
        fileName: 'roof.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(jobFile.uploadUrl, 'image/png', pixel);
      await ok('POST', `/attachments/${jobFile.id}/complete`, {});
      records.jobFile = jobFile;
      const field = (id, type) => ({ id, type, label: id, required: false });
      records.template = await ok('POST', '/checklist-templates', {
        name: `Site check ${suffix}`,
        description: 'Synthetic',
        autoAttachJobs: false,
        autoAttachAssessments: false,
        sections: [{ id: 'main', title: 'Main', fields: [field('photos', 'IMAGE'), field('signature', 'SIGNATURE')] }],
      });
      // A form attached to a job applies to its visits; each visit keeps its own answers.
      const visit = await ok('POST', `/jobs/${records.job.id}/visits`, {
        startAt: '2040-02-05T04:30:00.000Z',
        endAt: '2040-02-05T05:30:00.000Z',
        assignedUserIds: [],
      });
      await ok('POST', `/jobs/${records.job.id}/checklists`, { templateId: records.template.id });
      const instance = (await ok('GET', `/visits/${visit.id}/checklists`))[0];
      const kept = await checklistImage(instance, 'photos'),
        replaced = await checklistImage(instance, 'photos'),
        signature = await checklistImage(instance, 'signature');
      const first = await ok('POST', `/checklist-instances/${instance.id}/save`, {
        version: instance.version,
        idempotencyKey: randomUUID(),
        answers: { photos: { assetIds: [replaced.id] } },
      });
      await ok('POST', `/checklist-instances/${instance.id}/save`, {
        version: first.version,
        idempotencyKey: randomUUID(),
        answers: { photos: { assetIds: [kept.id] }, signature: { assetId: signature.id, signerName: 'Client' } },
      });
      records.kept = kept;
      // An assessment checklist on a request of the client, and a request of another client.
      const request = await ok('POST', '/requests', {
        clientId: clients.main.id,
        propertyId: records.property.id,
        title: `Hedge trim ${suffix}`,
      });
      const assessment = await ok('POST', `/requests/${request.id}/assessment`, {
        startAt: '2040-02-06T04:30:00Z',
        endAt: '2040-02-06T05:30:00Z',
        assignedUserIds: [],
      });
      await ok('POST', `/assessments/${assessment.id}/checklists`, { templateId: records.template.id });
      const target = (await ok('GET', `/assessments/${assessment.id}/checklists`))[0];
      const hedge = await checklistImage(target, 'photos');
      await ok('POST', `/checklist-instances/${target.id}/save`, {
        version: target.version,
        idempotencyKey: randomUUID(),
        answers: { photos: { assetIds: [hedge.id] } },
      });
      records.request = request;
      records.hedge = hedge;
      const neighbourJob = await ok('POST', '/jobs', {
        clientId: clients.neighbour.id,
        title: 'Neighbour job',
        lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      });
      const neighbourFile = await ok('POST', `/jobs/${neighbourJob.id}/attachments`, {
        fileName: 'neighbour.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(neighbourFile.uploadUrl, 'image/png', pixel);
      await ok('POST', `/attachments/${neighbourFile.id}/complete`, {});

      const listed = await ok('GET', `/clients/${clients.main.id}/files`);
      const byName = Object.fromEntries(listed.items.map((file) => [file.fileName, file]));
      assert.deepEqual(
        listed.items.map((file) => file.id).sort(),
        [hedge.id, kept.id, jobFile.id, records.survey.id].sort(),
        'pending uploads are not listed',
      );
      assert.ok(
        !listed.items.some((file) => [replaced.id, signature.id].includes(file.id)),
        'a replaced image and a signature are not files',
      );
      const roof = byName['roof.png'];
      assert.deepEqual(
        [roof.kind, roof.source, roof.property, roof.downloadPath],
        [
          'ATTACHMENT',
          {
            kind: 'JOB',
            id: records.job.id,
            number: records.job.number,
            title: `Roof repair ${suffix}`,
            formName: null,
            note: false,
          },
          { id: records.property.id, name: 'Main house', address: '12 Lake Road, Pune, 411001' },
          `attachments/${jobFile.id}/download`,
        ],
      );
      const image = listed.items.find((file) => file.id === kept.id);
      assert.deepEqual(
        [
          image.kind,
          image.source.kind,
          image.source.id,
          image.source.formName,
          image.property.id,
          image.downloadPath,
          image.addedBy,
        ],
        [
          'CHECKLIST_IMAGE',
          'JOB',
          records.job.id,
          `Site check ${suffix}`,
          records.property.id,
          `checklist-assets/${kept.id}/download`,
          'cf-admin',
        ],
      );
      const requestImage = listed.items.find((file) => file.id === hedge.id);
      assert.deepEqual(
        [requestImage.source.kind, requestImage.source.id, requestImage.source.title, requestImage.source.number],
        ['REQUEST', request.id, `Hedge trim ${suffix}`, null],
      );
      assert.deepEqual(
        listed.items.map((file) => file.addedAt),
        [...listed.items.map((file) => file.addedAt)].sort().reverse(),
        'newest first',
      );
      assert.equal(
        listed.items.every((file) => file.size > 0),
        true,
      );
      const saved = await ok('GET', `/checklist-assets/${kept.id}/download?download=1`);
      assert.match(
        decodeURIComponent(new URL(saved.url).searchParams.get('response-content-disposition')),
        /^attachment; /,
      );
      assert.match(
        decodeURIComponent(
          new URL((await ok('GET', `/checklist-assets/${kept.id}/download`)).url).searchParams.get(
            'response-content-disposition',
          ),
        ),
        /^inline; /,
      );
      assert.deepEqual(
        (await ok('GET', `/clients/${clients.neighbour.id}/files`)).items.map((file) => file.fileName),
        ['neighbour.png'],
      );
      assert.deepEqual((await ok('GET', `/clients/${clients.empty.id}/files`)).items, []);
    },
  );

  // docs/features/catalog.md.
  await t.test(
    "a PNG or JPG from the client's files becomes a sealed item image that quote lines can use",
    async () => {
      const logo = await clientFile(clients.main.id, 'logo.png', 'image/png', pixel);
      const fromClient = await ok('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: logo.id }, cookies.office);
      assert.deepEqual(
        [fromClient.fileName, fromClient.contentType, fromClient.width, fromClient.height],
        ['logo.png', 'image/png', 1, 1],
      );
      const fromJob = await ok('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.jobFile.id });
      const fromChecklist = await ok('POST', '/item-images/copy', { kind: 'CHECKLIST_IMAGE', id: records.kept.id });
      assert.equal(new Set([fromClient.id, fromJob.id, fromChecklist.id]).size, 3, 'each copy is its own image');
      const stored = await db.itemImage.findUniqueOrThrow({ where: { id: fromChecklist.id } });
      assert.deepEqual(
        [stored.status, stored.uploadedById, stored.sealedKey === null, /^[0-9a-f]{64}$/.test(stored.sha256)],
        ['READY', users.admin.id, false, true],
      );
      const served = await fetch(`${base}/item-images/${fromClient.id}`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual([served.status, Buffer.from(await served.arrayBuffer()).equals(pixel)], [200, true]);
      const quote = await ok('POST', '/quotes', {
        clientId: clients.main.id,
        title: `Pictured ${suffix}`,
        lineItems: [{ name: 'Planter', quantity: 1, unitPriceCents: 4500, imageId: fromChecklist.id }],
      });
      assert.equal(quote.lineItems[0].imageId, fromChecklist.id);
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'item_image.copied', entityId: fromClient.id },
      });
      assert.deepEqual(
        [audit.actorId, audit.metadata.sourceKind, audit.metadata.sourceId],
        [users.office.id, 'ATTACHMENT', logo.id],
      );
    },
  );

  await t.test('only PNG or JPG files the user can open, by users who edit quotes, jobs or invoices', async () => {
    const pdfCopy = await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.survey.id });
    assert.deepEqual([pdfCopy.status, pdfCopy.data.message], [400, 'An item image is a PNG or JPG image']);
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.jobFile.id }, cookies.viewer)).status,
      403,
      'a Viewer edits nothing',
    );
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.jobFile.id }, cookies.field)).status,
      403,
    );
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.jobFile.id }, cookies.foreign)).status,
      404,
    );
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'CHECKLIST_IMAGE', id: records.jobFile.id })).status,
      404,
      'the kind must match',
    );
    assert.equal((await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: 'missing' })).status, 404);
    assert.equal((await api('POST', '/item-images/copy', { kind: 'FILE', id: records.jobFile.id })).status, 400);
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.jobFile.id, fileName: 'x' })).status,
      400,
    );
  });

  // docs/features/permissions.md.
  await t.test('the Files and media switch gates the gallery and client files, not job files', async () => {
    const refused = await api('GET', `/clients/${clients.main.id}/files`, undefined, cookies.viewer);
    assert.deepEqual(
      [refused.status, refused.data.message],
      [403, 'Files and media permission required'],
      'the Viewer preset leaves it off',
    );
    assert.equal((await api('GET', `/clients/${clients.main.id}/files`, undefined, cookies.nofiles)).status, 403);
    assert.equal(
      (await api('GET', `/attachments/${records.survey.id}/download`, undefined, cookies.nofiles)).status,
      403,
      'a client file',
    );
    assert.equal(
      (await api('GET', `/attachments/${records.survey.id}/download`, undefined, cookies.viewer)).status,
      403,
    );
    assert.equal(
      (
        await api(
          'POST',
          `/clients/${clients.main.id}/attachments`,
          { fileName: 'plan.pdf', contentType: 'application/pdf', size: 100 },
          cookies.nofiles,
        )
      ).status,
      403,
      'adding needs the switch too',
    );
    assert.equal(
      (await api('GET', `/attachments/${records.jobFile.id}/download`, undefined, cookies.nofiles)).status,
      200,
      'job files follow job access',
    );
    assert.equal(
      (await api('GET', `/attachments/${records.jobFile.id}/download`, undefined, cookies.viewer)).status,
      200,
    );
    const logo = await db.attachment.findFirstOrThrow({ where: { clientId: clients.main.id, fileName: 'logo.png' } });
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: logo.id }, cookies.nofiles)).status,
      403,
      'copying a client file into an item image',
    );
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: records.jobFile.id }, cookies.nofiles)).status,
      201,
      'a job file can still be copied',
    );
  });

  await t.test(
    "job files keep job access: field users reach only their assigned jobs' files, never client files",
    async () => {
      assert.equal(
        (await api('GET', `/attachments/${records.jobFile.id}/download`, undefined, cookies.field)).status,
        404,
        'not assigned to the job',
      );
      assert.equal(
        (
          await api(
            'POST',
            `/clients/${clients.main.id}/attachments`,
            { fileName: 'x.pdf', contentType: 'application/pdf', size: 10 },
            cookies.field,
          )
        ).status,
        403,
      );
    },
  );

  await t.test('a client with files is kept when deleting, and the reason names the files', async () => {
    const lone = await ok('POST', '/clients', { name: `Lone file client ${suffix}` });
    await clientFile(lone.id, 'gate.png', 'image/png', pixel);
    const impact = await ok('GET', `/clients/${lone.id}/deletion`);
    assert.deepEqual(
      [impact.deletable, impact.blockers, impact.message],
      [
        false,
        ['1 file'],
        'This client has 1 file, so they cannot be deleted. Archive them instead to keep their history.',
      ],
    );
    const refused = await api('DELETE', `/clients/${lone.id}`, { confirm: true });
    assert.deepEqual([refused.status, refused.data.code], [409, 'CLIENT_HAS_RECORDS']);
    // Emails sent from the client profile also keep the client.
    const emailed = await ok('POST', '/clients', {
      name: `Emailed client ${suffix}`,
      email: `cf-emailed-${suffix}@example.invalid`,
    });
    await ok('POST', `/clients/${emailed.id}/email`, { subject: 'Hello', message: 'A note.' });
    assert.deepEqual((await ok('GET', `/clients/${emailed.id}/deletion`)).blockers, ['1 emailed message']);
    assert.equal((await ok('GET', `/clients/${clients.empty.id}/deletion`)).deletable, true);
  });

  await t.test(
    'several files download as one ZIP with their exact bytes; only the client’s files, within the limits',
    async () => {
      const { crc32 } = await import('node:zlib');
      const readZip = (zip) => {
        const end = zip.length - 22;
        assert.equal(zip.readUInt32LE(end), 0x06054b50);
        const out = [];
        let at = zip.readUInt32LE(end + 16);
        for (let index = 0; index < zip.readUInt16LE(end + 10); index++) {
          assert.equal(zip.readUInt32LE(at), 0x02014b50);
          const crc = zip.readUInt32LE(at + 16),
            size = zip.readUInt32LE(at + 20),
            nameLength = zip.readUInt16LE(at + 28),
            local = zip.readUInt32LE(at + 42);
          const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
          const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28),
            data = zip.subarray(dataAt, dataAt + size);
          assert.equal(crc32(data) >>> 0, crc, name);
          out.push({ name, data });
          at += 46 + nameLength;
        }
        return out;
      };
      const download = (body, cookie = cookies.office, clientId = clients.main.id) =>
        fetch(`${base}/clients/${clientId}/files/download`, {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
          body: JSON.stringify(body),
        });
      const gallery = await ok('GET', `/clients/${clients.main.id}/files`, undefined, cookies.office);
      const survey = gallery.items.find((file) => file.fileName === 'site-survey.pdf'),
        roof = gallery.items.find((file) => file.fileName === 'roof.png'),
        image = gallery.items.find((file) => file.kind === 'CHECKLIST_IMAGE');
      const chosen = [survey, roof, image].map((file) => ({ kind: file.kind, id: file.id }));
      const response = await download({ files: chosen });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/zip');
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.match(
        response.headers.get('content-disposition'),
        /^attachment; filename="Files-client-[\w-]+-files-\d{4}-\d{2}-\d{2}\.zip"; filename\*=UTF-8''Files%20client%20/,
      );
      const entries = readZip(Buffer.from(await response.arrayBuffer()));
      assert.deepEqual(
        entries.map((entry) => entry.name),
        ['site-survey.pdf', 'roof.png', image.fileName],
      );
      assert.deepEqual(
        entries.map((entry) => entry.data.toString('hex')),
        [pdf.toString('hex'), pixel.toString('hex'), pixel.toString('hex')],
        'the stored bytes, unchanged',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'client.files_downloaded', entityId: clients.main.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.deepEqual([audit.actorId, audit.metadata.count], [users.office.id, 3]);
      // Two files with the same name are both kept.
      const twin = await clientFile(clients.main.id, 'roof.png', 'image/png', pixel);
      const twins = readZip(
        Buffer.from(
          await (
            await download({
              files: [
                { kind: 'ATTACHMENT', id: roof.id },
                { kind: 'ATTACHMENT', id: twin.id },
              ],
            })
          ).arrayBuffer(),
        ),
      );
      assert.deepEqual(
        twins.map((entry) => entry.name),
        ['roof.png', 'roof (2).png'],
      );
      // Only the client's own gallery, for people with Files and media, within 50 files.
      const other = await clientFile(clients.neighbour.id, 'next-door.png', 'image/png', pixel);
      const statuses = await Promise.all(
        [
          download({ files: [...chosen, { kind: 'ATTACHMENT', id: other.id }] }),
          download({ files: chosen }, cookies.nofiles),
          download({ files: chosen }, cookies.field),
          download({ files: chosen }, null),
          download({ files: chosen }, cookies.foreign),
          download({ files: [chosen[0], chosen[0]] }),
          download({ files: [] }),
          download({ files: Array.from({ length: 51 }, (_, index) => ({ kind: 'ATTACHMENT', id: `x${index}` })) }),
          download({ files: [{ kind: 'SIGNATURE', id: survey.id }] }),
        ].map(async (request) => (await request).status),
      );
      assert.deepEqual(statuses, [404, 403, 403, 401, 404, 400, 400, 400, 400]);
    },
  );

  // "Supported attachment file types" (migration 065).
  await t.test(
    'Word, Excel, PowerPoint, text, CSV, MP4 video and audio files up to 500 MB; documents always download',
    async () => {
      const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const docx = await clientFile(
        clients.main.id,
        'Scope of work.docx',
        docxType,
        Buffer.from('PK\u0003\u0004 synthetic document'),
      );
      const video = await clientFile(
        clients.main.id,
        'walkthrough.mp4',
        'video/mp4',
        Buffer.from('synthetic video bytes'),
      );
      const listed = (await ok('GET', `/clients/${clients.main.id}/files`)).items;
      assert.deepEqual(
        [docx.id, video.id].map((id) => listed.find((row) => row.id === id)?.contentType),
        [docxType, 'video/mp4'],
      );
      const disposition = async (id, inline) =>
        decodeURIComponent(
          new URL((await ok('GET', `/attachments/${id}/download${inline ? '?inline=1' : ''}`)).url).searchParams.get(
            'response-content-disposition',
          ),
        );
      assert.match(await disposition(docx.id, true), /^attachment; /, 'a document is saved even when asked to open');
      assert.match(await disposition(video.id, true), /^inline; /, 'a video opens in the browser');
      const opened = await fetch((await ok('GET', `/attachments/${video.id}/download?inline=1`)).url);
      assert.deepEqual([opened.status, opened.headers.get('content-type')], [200, 'video/mp4']);
      const intent = (fileName, contentType, size = 100) =>
        api('POST', `/clients/${clients.main.id}/attachments`, { fileName, contentType, size });
      const allowed = await Promise.all(
        [
          ['prices.csv', 'text/csv'],
          ['readme.txt', 'text/plain'],
          ['costs.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
          ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
          ['memo.mp3', 'audio/mpeg'],
          ['memo.wav', 'audio/wav'],
          ['gate.avif', 'image/avif'],
          ['big.mp4', 'video/mp4', 500_000_000],
        ].map(async ([name, type, size]) => (await intent(name, type, size)).status),
      );
      assert.deepEqual(allowed, [201, 201, 201, 201, 201, 201, 201, 201]);
      const refused = await Promise.all(
        [
          ['page.html', 'text/html'],
          ['logo.svg', 'image/svg+xml'],
          ['clip.mov', 'video/quicktime'],
          ['page.html', 'text/plain'],
          ['run.exe', 'video/mp4'],
          ['notes', 'text/plain'],
          ['huge.mp4', 'video/mp4', 500_000_001],
        ].map(async ([name, type, size]) => (await intent(name, type, size)).status),
      );
      assert.deepEqual(
        refused,
        [400, 400, 400, 400, 400, 400, 400],
        'unsupported types, a name that does not match its type, and over 500 MB',
      );
      assert.match(
        JSON.stringify((await intent('page.html', 'text/plain')).data),
        /The file name must end in an extension of its type/,
      );
      // A note and a job take the same types.
      const job = await ok('POST', '/jobs', {
        clientId: clients.main.id,
        title: 'File types job',
        lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      });
      assert.equal(
        (
          await api('POST', `/jobs/${job.id}/attachments`, {
            fileName: 'site.mp4',
            contentType: 'video/mp4',
            size: 1000,
          })
        ).status,
        201,
      );
    },
  );
});

// a job's or client's own file is removed with a reason; it is hidden everywhere and kept for the record (migration 112).
test('removing job and client files with a reason', async () => {
  const owner = await ok('POST', '/clients', { name: `Removal client ${suffix}` });
  const job = await ok('POST', '/jobs', {
    clientId: owner.id,
    title: `Removal job ${suffix}`,
    lineItems: [{ name: 'Repair', quantity: 1, unitPriceCents: 5000 }],
  });
  const own = await clientFile(owner.id, 'old-plan.pdf', 'application/pdf', pdf, cookies.office);
  const jobFile = await ok('POST', `/jobs/${job.id}/attachments`, {
    fileName: 'roof.png',
    contentType: 'image/png',
    size: pixel.length,
  });
  await put(jobFile.uploadUrl, 'image/png', pixel);
  await ok('POST', `/attachments/${jobFile.id}/complete`, {});
  const pending = await ok('POST', `/clients/${owner.id}/attachments`, {
    fileName: 'late.png',
    contentType: 'image/png',
    size: pixel.length,
  });
  const clientPath = `/clients/${owner.id}/attachments/${own.id}`,
    jobPath = `/jobs/${job.id}/attachments/${jobFile.id}`;
  for (const [cookie, status] of [
    [cookies.viewer, 403],
    [cookies.field, 403],
    [null, 401],
  ]) {
    assert.equal((await api('DELETE', clientPath, { reason: 'Old' }, cookie)).status, status, `client file ${status}`);
    assert.equal((await api('DELETE', jobPath, { reason: 'Old' }, cookie)).status, status, `job file ${status}`);
  }
  assert.equal(
    (await api('DELETE', clientPath, { reason: 'Old' }, cookies.nofiles)).status,
    403,
    'client files need Files and media',
  );
  for (const invalid of [{}, { reason: '   ' }, { reason: 'x'.repeat(501) }, { reason: 'Old', extra: 1 }])
    assert.equal((await api('DELETE', clientPath, invalid)).status, 400, JSON.stringify(invalid).slice(0, 40));
  assert.equal(
    (await api('DELETE', `/clients/${owner.id}/attachments/${jobFile.id}`, { reason: 'Old' })).status,
    404,
    "a job file is not the client's own file",
  );
  assert.equal(
    (await api('DELETE', `/clients/${clients.main.id}/attachments/${own.id}`, { reason: 'Old' })).status,
    404,
    'another client',
  );
  assert.equal(
    (await api('DELETE', `/clients/${owner.id}/attachments/${pending.id}`, { reason: 'Old' })).status,
    404,
    'an unfinished upload',
  );
  assert.equal(
    (await api('DELETE', `/clients/${clients.foreign.id}/attachments/${own.id}`, { reason: 'Old' })).status,
    404,
    'another company',
  );
  const removed = await ok('DELETE', clientPath, { reason: '  Superseded plan  ' }, cookies.office);
  assert.deepEqual([removed.removed, removed.reason], [true, 'Superseded plan']);
  const again = await api('DELETE', clientPath, { reason: 'Again' });
  assert.deepEqual([again.status, again.data.code], [409, 'FILE_ALREADY_REMOVED']);
  await ok('DELETE', jobPath, { reason: 'Uploaded to the wrong job' });
  const gallery = await ok('GET', `/clients/${owner.id}/files`);
  assert.ok(!gallery.items.some((item) => [own.id, jobFile.id].includes(item.id)), 'hidden from the gallery');
  assert.deepEqual(await ok('GET', `/jobs/${job.id}/attachments`), [], 'hidden from the job');
  assert.equal((await api('GET', `/attachments/${own.id}/download`)).status, 404, 'no longer opens');
  const kept = await db.attachment.findUniqueOrThrow({ where: { id: own.id } });
  assert.deepEqual(
    [kept.status, kept.removalReason, kept.removedById, !!kept.removedAt],
    ['READY', 'Superseded plan', users.office.id, true],
    'kept for the record',
  );
  const audits = await db.auditLog.findMany({
    where: {
      companyId: company.id,
      action: { in: ['client.file_removed', 'job.file_removed'] },
      entityId: { in: [owner.id, job.id] },
    },
    orderBy: { createdAt: 'asc' },
  });
  assert.deepEqual(
    audits.map((row) => [row.action, row.metadata.fileName, row.metadata.reason]),
    [
      ['client.file_removed', 'old-plan.pdf', 'Superseded plan'],
      ['job.file_removed', 'roof.png', 'Uploaded to the wrong job'],
    ],
  );
  await assert.rejects(
    db.attachment.update({ where: { id: own.id }, data: { removedAt: null, removedById: null, removalReason: null } }),
    /removed_fixed/,
  );
  assert.equal(
    (await ok('GET', `/clients/${owner.id}/deletion`)).deletable,
    false,
    'a removed file still keeps the client, like other kept records',
  );
});
