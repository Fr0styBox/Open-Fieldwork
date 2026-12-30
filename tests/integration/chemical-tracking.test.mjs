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
const password = `Chemical-tracking-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  viewerCookie,
  foreignCookie,
  users;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return {
    status: response.status,
    data,
    type: response.headers.get('content-type'),
    disposition: response.headers.get('content-disposition'),
  };
}
async function ok(method, path, body, cookie = adminCookie) {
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

before(async () => {
  company = await db.company.create({
    data: { name: `Chemical tracking verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({
    data: { name: `Chemical tracking isolation ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, viewer, outsider] = await Promise.all([
    user('ct-admin', 'ADMIN'),
    user('ct-office', 'OFFICE'),
    user('ct-field', 'FIELD'),
    user('ct-viewer', 'OFFICE'),
    user('ct-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field, viewer, outsider };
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
    if (server.exitCode !== null) throw new Error(`Chemical tracking API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Chemical tracking API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, viewerCookie, foreignCookie] = await Promise.all(
    [admin, office, field, viewer, outsider].map(login),
  );
  await ok('PUT', `/users/${viewer.id}/permissions`, { preset: 'VIEWER' });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// The contract in docs/features/chemical-tracking.md.
const key = () => randomUUID().slice(0, 6);
function day(offset = 0) {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${text}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const newClient = (name) => ok('POST', '/clients', { name: `${name} ${suffix}`, email: `ct-${key()}@example.invalid` });
const newProperty = (clientId, name) =>
  ok('POST', `/clients/${clientId}/properties`, {
    name,
    address: `${Math.floor(Math.random() * 90) + 10} Synthetic Way`,
  });
const newJob = (clientId, propertyId) =>
  ok('POST', '/jobs', {
    clientId,
    propertyId,
    title: `Lawn treatment ${key()}`,
    lineItems: [{ name: 'Weed control', quantity: 1, unitPriceCents: 5000 }],
  });

test('chemical tracking', async (t) => {
  let alder,
    alderHome,
    alderBack,
    alderJob,
    birch,
    cedar,
    cedarHome,
    cedarJob,
    glyphosate,
    neem,
    copper,
    mixture,
    treatment;
  const treat = (extra = {}, cookie = officeCookie) =>
    api(
      'POST',
      '/chemical-treatments',
      {
        clientId: alder.id,
        propertyId: alderHome.id,
        jobId: alderJob.id,
        applicatorId: users.field.id,
        appliedOn: day(0),
        items: [{ chemicalId: glyphosate.id, concentration: '2%' }],
        ...extra,
      },
      cookie,
    );

  await t.test('administrators set up tracking: the switch, license numbers, chemicals and tank mixtures', async () => {
    alder = await newClient('Alder Works');
    alderHome = await newProperty(alder.id, 'Front lawn');
    alderBack = await newProperty(alder.id, 'Back garden');
    alderJob = await newJob(alder.id, alderHome.id);
    birch = await newClient('Birch Studio');
    cedar = await newClient('Cedar House');
    cedarHome = await newProperty(cedar.id, 'Main');
    cedarJob = await newJob(cedar.id, cedarHome.id);
    const initial = await ok('GET', '/chemical-tracking', undefined, officeCookie);
    assert.deepEqual(
      [initial.enabled, initial.companyLicenseNo, initial.canManage, initial.chemicals, initial.mixtures],
      [false, null, false, [], []],
    );
    assert.equal((await ok('GET', '/chemical-tracking')).canManage, true);
    assert.equal(
      (await api('PUT', '/chemical-tracking', { enabled: true }, officeCookie)).status,
      403,
      'settings are for administrators',
    );
    assert.equal(
      (
        await api(
          'POST',
          '/chemical-treatments',
          { clientId: alder.id, propertyId: alderHome.id, appliedOn: day(0), items: [{ chemicalId: 'c'.repeat(25) }] },
          officeCookie,
        )
      ).data.code,
      'CHEMICAL_TRACKING_OFF',
    );
    await ok('PUT', '/chemical-tracking', {
      enabled: true,
      companyLicenseNo: ' PCO-1234 ',
      applicators: [{ userId: users.field.id, licenseNo: 'APP-77' }],
    });
    assert.equal(
      (await api('PUT', '/chemical-tracking', { applicators: [{ userId: users.outsider.id, licenseNo: 'X' }] })).status,
      404,
      "another company's team member",
    );
    const settings = await ok('GET', '/chemical-tracking', undefined, officeCookie);
    assert.deepEqual(
      [
        settings.enabled,
        settings.companyLicenseNo,
        settings.applicators.find((row) => row.id === users.field.id).licenseNo,
      ],
      [true, 'PCO-1234', 'APP-77'],
    );
    assert.equal(
      (await ok('GET', '/auth/me', undefined, officeCookie)).company.chemicalTrackingEnabled,
      true,
      'the session knows to show Chemicals',
    );
    glyphosate = await ok('POST', '/chemicals', {
      name: 'Glyphosate 41%',
      registrationNo: 'REG-100',
      defaultPest: 'Broadleaf weeds',
    });
    neem = await ok('POST', '/chemicals', { name: 'Neem oil' });
    copper = await ok('POST', '/chemicals', { name: 'Copper fungicide', registrationNo: '' });
    assert.equal(copper.registrationNo, null, 'an empty registration number is none');
    assert.equal((await api('POST', '/chemicals', { name: 'neem OIL' })).data.code, 'CHEMICAL_NAME_TAKEN');
    assert.equal((await api('POST', '/chemicals', { name: 'Sulphur' }, officeCookie)).status, 403);
    mixture = await ok('POST', '/tank-mixtures', {
      name: 'Spring weed mix',
      items: [
        { chemicalId: glyphosate.id, concentration: '2%' },
        { chemicalId: neem.id, concentration: '0.5%' },
      ],
    });
    assert.equal(
      (await api('POST', '/tank-mixtures', { name: 'SPRING weed mix', items: [{ chemicalId: neem.id }] })).data.code,
      'MIXTURE_NAME_TAKEN',
    );
    assert.equal(
      (await api('POST', '/tank-mixtures', { name: 'Unknown', items: [{ chemicalId: 'c'.repeat(25) }] })).status,
      400,
    );
    const listed = await ok('GET', '/chemical-tracking', undefined, officeCookie);
    assert.deepEqual(
      listed.chemicals.map((row) => [row.name, row.inUse]),
      [
        ['Copper fungicide', false],
        ['Glyphosate 41%', true],
        ['Neem oil', true],
      ],
    );
    assert.deepEqual(
      listed.mixtures[0].items.map((item) => [item.name, item.concentration]),
      [
        ['Glyphosate 41%', '2%'],
        ['Neem oil', '0.5%'],
      ],
    );
  });

  await t.test(
    'office staff record a treatment with its address, job, applicator, chemicals, application and weather',
    async () => {
      const recorded = await treat({
        startTime: '09:00',
        endTime: '09:45',
        items: [
          { chemicalId: glyphosate.id, concentration: '2%' },
          { chemicalId: neem.id, concentration: '0.5%' },
        ],
        targetedPest: 'Broadleaf weeds',
        totalApplied: '4',
        units: 'L',
        applicationArea: '200 m²',
        applicationRate: '2 L / 100 m²',
        windDirection: 'NW',
        windVelocity: '8 km/h',
        temperature: '24 °C',
        apparatusInfo: 'Backpack sprayer',
        notes: '  Kept pets indoors.  ',
      });
      assert.equal(recorded.status, 201, JSON.stringify(recorded.data));
      treatment = recorded.data;
      assert.deepEqual(
        [
          treatment.client.name,
          treatment.property.name,
          treatment.job.number,
          treatment.applicator.name,
          treatment.applicatorLicenseNo,
          treatment.companyLicenseNo,
          treatment.notes,
        ],
        [alder.name, 'Front lawn', alderJob.number, 'ct-field', 'APP-77', 'PCO-1234', 'Kept pets indoors.'],
      );
      assert.deepEqual(
        treatment.items.map((item) => [item.name, item.registrationNo, item.concentration]),
        [
          ['Glyphosate 41%', 'REG-100', '2%'],
          ['Neem oil', null, '0.5%'],
        ],
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'chemical_treatment.recorded', entityId: treatment.id },
      });
      assert.deepEqual(
        [audit.actorId, audit.metadata.chemicals, audit.metadata.jobId],
        [users.office.id, 2, alderJob.id],
      );
      // The address, job and applicator belong to the client and company; chemicals come from the list, once each.
      for (const [extra, status, label] of [
        [{ propertyId: cedarHome.id }, 400, "another client's property"],
        [{ propertyId: null }, 400, 'a client with properties needs the service address'],
        [{ jobId: cedarJob.id }, 400, "another client's job"],
        [{ applicatorId: users.outsider.id }, 400, "another company's applicator"],
        [{ items: [{ chemicalId: neem.id }, { chemicalId: neem.id }] }, 400, 'each chemical once'],
        [{ items: [{ chemicalId: 'c'.repeat(25) }] }, 400, 'an unlisted chemical'],
        [{ startTime: '10:00', endTime: '09:00' }, 400, 'the end before the start'],
        [{ appliedOn: '2026-02-30' }, 400, 'a real date'],
        [{ clientId: 'c'.repeat(25) }, 404, 'an unknown client'],
      ])
        assert.equal((await treat(extra)).status, status, label);
      const plain = await ok(
        'POST',
        '/chemical-treatments',
        { clientId: birch.id, appliedOn: day(-1), items: [{ chemicalId: neem.id }] },
        officeCookie,
      );
      assert.deepEqual(
        [plain.propertyId, plain.jobId, plain.applicatorId, plain.applicatorLicenseNo, plain.startTime],
        [null, null, null, null, null],
        'a client without properties, with the applicator set later',
      );
    },
  );

  await t.test('records keep what was recorded when the list, licenses or applicator change', async () => {
    await ok('PATCH', `/chemicals/${glyphosate.id}`, { name: 'Glyphosate 41% SL', registrationNo: 'REG-101' });
    await ok('PUT', '/chemical-tracking', {
      companyLicenseNo: 'PCO-9',
      applicators: [{ userId: users.field.id, licenseNo: 'APP-88' }],
    });
    let stored = await ok('GET', `/chemical-treatments/${treatment.id}`, undefined, officeCookie);
    assert.deepEqual(
      [
        stored.items[0].name,
        stored.items[0].registrationNo,
        stored.applicatorLicenseNo,
        stored.companyLicenseNo,
        stored.recordedBy,
      ],
      ['Glyphosate 41%', 'REG-100', 'APP-77', 'PCO-1234', 'ct-office'],
    );
    await ok('PATCH', `/chemicals/${neem.id}`, { active: false });
    assert.match(JSON.stringify((await treat({ items: [{ chemicalId: neem.id }] })).data), /no longer active/);
    const body = {
      propertyId: alderBack.id,
      jobId: alderJob.id,
      applicatorId: users.field.id,
      appliedOn: day(0),
      startTime: '09:00',
      endTime: '10:15',
      items: [
        { chemicalId: neem.id, concentration: '1%' },
        { chemicalId: glyphosate.id, concentration: '2%' },
        { chemicalId: copper.id },
      ],
      targetedPest: 'Aphids',
      notes: 'Corrected after the visit.',
    };
    stored = await ok('PATCH', `/chemical-treatments/${treatment.id}`, body, officeCookie);
    assert.deepEqual(
      stored.items.map((item) => [item.name, item.registrationNo, item.concentration]),
      [
        ['Neem oil', null, '1%'],
        ['Glyphosate 41%', 'REG-100', '2%'],
        ['Copper fungicide', null, null],
      ],
      'kept chemicals keep their recorded names; a deactivated one may stay',
    );
    assert.deepEqual(
      [stored.property.name, stored.endTime, stored.targetedPest, stored.windDirection, stored.applicatorLicenseNo],
      ['Back garden', '10:15', 'Aphids', null, 'APP-77'],
      'an edit restates the treatment; the same applicator keeps the recorded license',
    );
    const changed = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'chemical_treatment.updated', entityId: treatment.id },
    });
    assert.deepEqual(
      changed.metadata.fields.sort(),
      [
        'applicationArea',
        'applicationRate',
        'apparatusInfo',
        'endTime',
        'notes',
        'propertyId',
        'targetedPest',
        'temperature',
        'totalApplied',
        'units',
        'windDirection',
        'windVelocity',
      ].sort(),
    );
    stored = await ok(
      'PATCH',
      `/chemical-treatments/${treatment.id}`,
      { ...body, applicatorId: users.admin.id },
      officeCookie,
    );
    assert.deepEqual(
      [stored.applicator.name, stored.applicatorLicenseNo],
      ['ct-admin', null],
      'a new applicator brings their current license',
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/chemical-treatments/${treatment.id}`,
          { ...body, items: [{ chemicalId: neem.id }, { chemicalId: 'c'.repeat(25) }] },
          officeCookie,
        )
      ).status,
      400,
    );
    assert.equal((await api('DELETE', `/chemicals/${glyphosate.id}`)).data.code, 'CHEMICAL_IN_USE');
    const unused = await ok('POST', '/chemicals', { name: `Unused ${key()}` });
    await ok('DELETE', `/chemicals/${unused.id}`);
    await ok('DELETE', `/tank-mixtures/${mixture.id}`);
    assert.equal(
      (await ok('GET', `/chemical-treatments/${treatment.id}`, undefined, officeCookie)).items.length,
      3,
      'deleting a mixture changes no record',
    );
  });

  await t.test(
    'the list sorts by date, client or applicator, exports a CSV, and a removal stays on record',
    async () => {
      await ok('PATCH', `/chemicals/${neem.id}`, { active: true });
      const late = await ok(
        'POST',
        '/chemical-treatments',
        {
          clientId: cedar.id,
          propertyId: cedarHome.id,
          applicatorId: users.field.id,
          appliedOn: day(-3),
          items: [{ chemicalId: neem.id }],
          notes: '=HYPERLINK("http://example.invalid")',
        },
        officeCookie,
      );
      const list = async (query = '') =>
        (await ok('GET', `/chemical-treatments${query}`, undefined, officeCookie)).items.map((row) => row.id);
      const byDate = await list();
      assert.ok(byDate.indexOf(treatment.id) < byDate.indexOf(late.id), 'newest first');
      const byClient = (await ok('GET', '/chemical-treatments?sort=client', undefined, officeCookie)).items.map(
        (row) => row.client.name,
      );
      assert.deepEqual(
        byClient,
        [...byClient].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
      );
      const byApplicator = (await ok('GET', '/chemical-treatments?sort=applicator', undefined, officeCookie)).items.map(
        (row) => row.applicator?.name ?? null,
      );
      assert.equal(byApplicator.at(-1), null, 'treatments without an applicator come last');
      assert.deepEqual(await list(`?clientId=${cedar.id}`), [late.id]);
      assert.deepEqual(await list(`?jobId=${alderJob.id}`), [treatment.id]);
      assert.equal((await api('GET', '/chemical-treatments?sort=pest', undefined, officeCookie)).status, 400);
      assert.equal(byDate.length, 3, 'three treatments in this company');
      const csv = await api('GET', '/chemical-treatments/export?sort=client', undefined, officeCookie);
      assert.equal(csv.status, 200);
      assert.match(csv.type, /^text\/csv/);
      assert.match(csv.disposition, /chemical-treatments\.csv/);
      const lines = csv.data.trimEnd().split('\r\n');
      assert.equal(lines.length, 4, 'a header and three treatments');
      assert.match(
        lines[0],
        /^\uFEFF"Date","Start time","End time","Client","Service address","Job","Applicator","Applicator license","Company license","Chemicals",/,
      );
      assert.ok(
        lines.some((line) => line.includes(`"'=HYPERLINK(""http://example.invalid"")"`)),
        'formulas are neutralised',
      );
      assert.ok(lines.some((line) => line.includes('"Neem oil 1%; Glyphosate 41% (REG-100) 2%; Copper fungicide"')));
      assert.ok(
        await db.auditLog.findFirst({ where: { companyId: company.id, action: 'chemical_treatment.exported' } }),
        'exports are audited',
      );
      await ok('DELETE', `/chemical-treatments/${late.id}`, undefined, officeCookie);
      assert.deepEqual(await list(`?clientId=${cedar.id}`), []);
      for (const [method, body] of [
        ['GET', undefined],
        ['PATCH', { appliedOn: day(0), items: [{ chemicalId: neem.id }], propertyId: cedarHome.id }],
        ['DELETE', undefined],
      ])
        assert.equal(
          (await api(method, `/chemical-treatments/${late.id}`, body, officeCookie)).status,
          404,
          `${method} a removed treatment`,
        );
      const removed = await db.chemicalTreatment.findUniqueOrThrow({
        where: { id: late.id },
        include: { items: true },
      });
      assert.deepEqual(
        [!!removed.deletedAt, removed.deletedById, removed.items.length],
        [true, users.office.id, 1],
        'the removal is kept with who removed it',
      );
      assert.ok(
        await db.auditLog.findFirst({
          where: { companyId: company.id, action: 'chemical_treatment.removed', entityId: late.id },
        }),
      );
    },
  );

  await t.test(
    'treatment records keep their job and service address; with tracking off they stay readable but none are added',
    async () => {
      const result = await api('DELETE', `/jobs/${alderJob.id}`, undefined, adminCookie);
      assert.deepEqual(
        [result.status, result.data.code, result.data.blockers],
        [409, 'JOB_HAS_RECORDS', ['1 chemical treatment record']],
      );
      const property = await api('DELETE', `/properties/${alderBack.id}`, { confirm: true });
      assert.deepEqual(
        [property.status, property.data.code, property.data.blockers],
        [409, 'PROPERTY_IN_USE', ['1 chemical treatment record']],
      );
      const removedOnly = await newJob(cedar.id, cedarHome.id);
      const temporary = await ok(
        'POST',
        '/chemical-treatments',
        {
          clientId: cedar.id,
          propertyId: cedarHome.id,
          jobId: removedOnly.id,
          appliedOn: day(0),
          items: [{ chemicalId: neem.id }],
        },
        officeCookie,
      );
      await ok('DELETE', `/chemical-treatments/${temporary.id}`, undefined, officeCookie);
      assert.deepEqual(
        (await api('DELETE', `/jobs/${removedOnly.id}`)).data.blockers,
        ['1 chemical treatment record'],
        'a removed record still keeps its job',
      );
      await ok('PUT', '/chemical-tracking', { enabled: false });
      assert.equal((await treat()).data.code, 'CHEMICAL_TRACKING_OFF');
      const kept = await ok('GET', '/chemical-treatments', undefined, officeCookie);
      assert.deepEqual([kept.enabled, kept.items.some((row) => row.id === treatment.id)], [false, true]);
      await ok('PUT', '/chemical-tracking', { enabled: true });
    },
  );

  await t.test('field users have no access, Viewers read only, and other companies are isolated', async () => {
    for (const [method, path] of [
      ['GET', '/chemical-tracking'],
      ['GET', '/chemical-treatments'],
      ['GET', `/chemical-treatments/${treatment.id}`],
      ['GET', '/chemical-treatments/export'],
      ['POST', '/chemical-treatments'],
    ])
      assert.equal(
        (
          await api(
            method,
            path,
            method === 'POST' ? { clientId: alder.id, appliedOn: day(0), items: [{ chemicalId: neem.id }] } : undefined,
            fieldCookie,
          )
        ).status,
        403,
        `field ${method} ${path}`,
      );
    assert.equal((await api('GET', '/chemical-treatments', undefined, viewerCookie)).status, 200);
    assert.equal((await treat({}, viewerCookie)).status, 403, 'a Viewer cannot record');
    assert.equal((await api('DELETE', `/chemical-treatments/${treatment.id}`, undefined, viewerCookie)).status, 403);
    assert.equal((await api('GET', '/chemical-treatments', undefined, null)).status, 401);
    await db.company.update({ where: { id: foreign.id }, data: { chemicalTrackingEnabled: true } });
    assert.equal((await api('GET', `/chemical-treatments/${treatment.id}`, undefined, foreignCookie)).status, 404);
    assert.equal(
      (
        await api(
          'PATCH',
          `/chemical-treatments/${treatment.id}`,
          { appliedOn: day(0), items: [{ chemicalId: neem.id }] },
          foreignCookie,
        )
      ).status,
      404,
    );
    assert.equal((await api('DELETE', `/chemical-treatments/${treatment.id}`, undefined, foreignCookie)).status, 404);
    assert.equal(
      (
        await api(
          'POST',
          '/chemical-treatments',
          { clientId: alder.id, appliedOn: day(0), items: [{ chemicalId: neem.id }] },
          foreignCookie,
        )
      ).status,
      404,
      "another company's client",
    );
    assert.equal((await api('PATCH', `/chemicals/${neem.id}`, { active: false }, foreignCookie)).status, 404);
    assert.deepEqual((await ok('GET', '/chemical-treatments', undefined, foreignCookie)).items, []);
    assert.deepEqual((await ok('GET', '/chemical-tracking', undefined, foreignCookie)).chemicals, []);
  });
});
