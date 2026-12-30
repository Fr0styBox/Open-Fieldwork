import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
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
const password = `Job-follow-ups-${randomUUID()}`;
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
  property,
  job;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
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
const publicApi = (method, token, body) =>
  api(method, `/public/job-follow-ups/${token}`, body, null, {
    'X-Forwarded-For': `10.20.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`,
  });
const tokenIn = (text) => text.match(/\/feedback\/([A-Za-z0-9_-]{43})/)?.[1];
const newJob = (title) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: property.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4000 }],
  });

before(async () => {
  company = await db.company.create({
    data: { name: `Follow-ups ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Follow-ups isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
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
        email: `${key}-fu-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Follow-ups API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Follow-ups API readiness failed: ${logs}`);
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
  client = await ok('POST', '/clients', { name: `Mira Shah ${suffix}`, email: `mira-fu-${suffix}@example.invalid` });
  property = await ok('POST', `/clients/${client.id}/properties`, {
    name: 'Home',
    address: '7 Synthetic Road',
    city: 'Pune',
  });
  await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Site contact',
    email: `site-fu-${suffix}@example.invalid`,
    propertyIds: [property.id],
  });
  await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Quiet contact',
    email: `quiet-fu-${suffix}@example.invalid`,
    jobFollowUpsEnabled: false,
  });
  job = await newJob('Spring hedge');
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

test('job follow-ups and the feedback survey', async (t) => {
  let token;
  await t.test('settings start off with the survey and the default question; administrators change them', async () => {
    assert.deepEqual(await ok('GET', '/job-follow-up-settings', undefined, cookies.office), {
      auto: false,
      survey: true,
      question: 'How likely are you to recommend us to a friend or colleague?',
      canManage: false,
    });
    assert.equal((await api('PUT', '/job-follow-up-settings', { auto: true }, cookies.office)).status, 403);
    for (const body of [{}, { question: 'Two\nlines' }, { question: ' ' }, { auto: 'yes' }])
      assert.equal((await api('PUT', '/job-follow-up-settings', body)).status, 400, JSON.stringify(body));
    assert.deepEqual(await ok('PUT', '/job-follow-up-settings', { question: 'How did we do?' }), {
      auto: false,
      survey: true,
      question: 'How did we do?',
      canManage: true,
    });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'company.job_follow_ups_updated' },
    });
    assert.deepEqual(
      [audit.metadata.before.question, audit.metadata.after.question],
      ['How likely are you to recommend us to a friend or colleague?', 'How did we do?'],
    );
  });

  await t.test(
    'a follow-up sent by hand asks the survey question; the client answers once on the linked page',
    async () => {
      const before = await ok('GET', `/jobs/${job.id}/follow-ups`, undefined, cookies.office);
      assert.deepEqual(
        [before.recipients, before.blocked, before.survey, before.question, before.items],
        [[client.email, `site-fu-${suffix}@example.invalid`], null, true, 'How did we do?', []],
        'the client and the contact covering the property; not the contact who opted out',
      );
      const preview = await ok(
        'POST',
        '/email-templates/preview',
        { kind: 'JOB_FOLLOW_UP', documentId: job.id },
        cookies.office,
      );
      assert.deepEqual(preview, {
        subject: `Thank you from Follow-ups ${suffix}`,
        body: `Hi Mira Shah ${suffix},\n\nThank you for choosing Follow-ups ${suffix} for job #${job.number}. We would love to hear how it went.`,
      });
      const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: true }, cookies.office);
      assert.deepEqual(sent.recipients, before.recipients);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'job.follow_up_queued', entityId: job.id },
      });
      assert.deepEqual(
        [audit.actorId, audit.metadata.automatic, audit.metadata.survey, audit.metadata.outboxId],
        [users.office.id, false, true, sent.outboxId],
      );
      const { message } = await deliver(sent.outboxId);
      assert.deepEqual([message.to, message.subject], [before.recipients, preview.subject]);
      token = tokenIn(message.text);
      assert.ok(token, message.text);
      assert.equal(
        message.text,
        `${preview.body}\n\nHow did we do?\nChoose a score from 0 to 10: http://localhost:3100/feedback/${token}`,
      );
      const row = await db.jobFollowUp.findUniqueOrThrow({ where: { id: sent.id } });
      assert.deepEqual(
        [row.tokenHash, row.automatic, row.sentById, row.question],
        [createHash('sha256').update(token).digest('hex'), false, users.office.id, 'How did we do?'],
        'only the hash is kept',
      );
      assert.ok(row.tokenExpiresAt.getTime() - Date.now() > 59 * 86_400_000, 'about 60 days');
      assert.deepEqual((await publicApi('GET', token)).data, {
        company: `Follow-ups ${suffix}`,
        question: 'How did we do?',
        answered: null,
      });
      for (const body of [
        { score: 11 },
        { score: 4.5 },
        { score: 9, comment: 'x'.repeat(2001) },
        { score: 9, extra: true },
      ])
        assert.equal((await publicApi('POST', token, body)).status, 400, JSON.stringify(body));
      const answered = await publicApi('POST', token, { score: 9, comment: '  Great crew, tidy work  ' });
      assert.equal(answered.status, 200, JSON.stringify(answered.data));
      assert.deepEqual([answered.data.answered.score, answered.data.answered.comment], [9, 'Great crew, tidy work']);
      const again = await publicApi('POST', token, { score: 2 });
      assert.deepEqual([again.status, again.data.code], [409, 'FOLLOW_UP_ANSWERED']);
      assert.equal((await publicApi('GET', token)).data.answered.score, 9, 'the answer stays as given');
      const record = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'job.follow_up_answered', entityId: job.id },
      });
      assert.deepEqual([record.actorId, record.metadata.score, record.metadata.commented], [null, 9, true]);
      const listed = await ok('GET', `/jobs/${job.id}/follow-ups`);
      assert.deepEqual(
        [
          listed.items.length,
          listed.items[0].score,
          listed.items[0].comment,
          listed.items[0].sentBy,
          listed.items[0].status,
        ],
        [1, 9, 'Great crew, tidy work', `office ${suffix}`, 'Sent'],
      );
      for (const bad of ['short', 'x'.repeat(43)]) assert.equal((await publicApi('GET', bad)).status, 404, bad);
      const communications = (await ok('GET', `/clients/${client.id}/communications`)).items.find(
        (item) => item.type === 'job.follow_up',
      );
      assert.deepEqual([communications.reference.kind, communications.reference.id], ['JOB', job.id]);
    },
  );

  await t.test('without the survey there is no link; an expired link answers 410', async () => {
    const plain = await ok('POST', `/jobs/${job.id}/follow-ups`, {
      survey: false,
      message: { subject: 'Thanks again', body: 'We appreciate your business.' },
    });
    const { message } = await deliver(plain.outboxId);
    assert.deepEqual(
      [message.subject, message.text, tokenIn(message.text)],
      ['Thanks again', 'We appreciate your business.', undefined],
    );
    assert.equal((await db.jobFollowUp.findUniqueOrThrow({ where: { id: plain.id } })).tokenHash, null);
    const asked = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: true });
    const late = tokenIn((await deliver(asked.outboxId)).message.text);
    await db.jobFollowUp.update({ where: { id: asked.id }, data: { tokenExpiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await publicApi('GET', late)).status, 410);
    assert.equal((await publicApi('POST', late, { score: 5 })).status, 410);
  });

  await t.test(
    'closing a job sends one automatically when the company turns it on; opt-outs are honoured',
    async () => {
      const quiet = await newJob('Quiet close');
      await ok('POST', `/jobs/${quiet.id}/complete`, {});
      assert.equal(await db.jobFollowUp.count({ where: { jobId: quiet.id } }), 0, 'automatic follow-ups start off');
      await ok('PUT', '/job-follow-up-settings', { auto: true, survey: false });
      const closing = await newJob('Autumn tidy');
      await ok('POST', `/jobs/${closing.id}/complete`, {});
      const [automatic] = await db.jobFollowUp.findMany({ where: { jobId: closing.id } });
      assert.deepEqual(
        [automatic.automatic, automatic.sentById, automatic.survey, automatic.question],
        [true, null, false, null],
      );
      const queued = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'job.follow_up_queued', entityId: closing.id },
      });
      assert.deepEqual(
        [queued.actorId, queued.metadata.automatic],
        [users.admin.id, true],
        'recorded for the person who closed it',
      );
      const { message } = await deliver(automatic.outboxId);
      assert.equal(tokenIn(message.text), undefined, 'the company turned the survey off for automatic follow-ups');
      await ok('POST', `/jobs/${closing.id}/reopen`, {});
      await ok('POST', `/jobs/${closing.id}/complete`, {});
      assert.equal(await db.jobFollowUp.count({ where: { jobId: closing.id } }), 2, 'closing again sends again');
      // The client turns follow-ups off: the contact covering the property still gets one; a queued one goes to what is left.
      await ok('PATCH', `/clients/${client.id}`, { jobFollowUpsEnabled: false });
      const narrowed = await ok('GET', `/jobs/${closing.id}/follow-ups`);
      assert.deepEqual([narrowed.recipients, narrowed.blocked], [[`site-fu-${suffix}@example.invalid`], null]);
      const contacts = await db.clientContact.findMany({ where: { clientId: client.id } });
      await db.clientContact.updateMany({
        where: { id: { in: contacts.map((row) => row.id) } },
        data: { jobFollowUpsEnabled: false },
      });
      const blocked = await ok('GET', `/jobs/${closing.id}/follow-ups`);
      assert.deepEqual([blocked.recipients, blocked.blocked], [[], 'This client turned job follow-ups off.']);
      const refused = await api('POST', `/jobs/${closing.id}/follow-ups`, { survey: true });
      assert.deepEqual([refused.status, refused.data.code], [409, 'FOLLOW_UP_NO_RECIPIENT']);
      const waiting = (
        await db.jobFollowUp.findMany({ where: { jobId: closing.id }, orderBy: { createdAt: 'desc' } })
      )[0];
      const { message: none, event } = await deliver(waiting.outboxId);
      assert.equal(none, null);
      assert.deepEqual(
        [event.status, event.lastError],
        ['NEEDS_CONFIGURATION', 'FOLLOW_UP_NO_RECIPIENT'],
        'opted out before it went out',
      );
      const silent = await newJob('Opted out close');
      await ok('POST', `/jobs/${silent.id}/complete`, {});
      assert.equal(await db.jobFollowUp.count({ where: { jobId: silent.id } }), 0, 'nobody to send to, nothing queued');
      await ok('PATCH', `/clients/${client.id}`, { jobFollowUpsEnabled: true });
      await ok('PUT', '/job-follow-up-settings', { auto: false, survey: true });
    },
  );

  await t.test('who may send and see follow-ups; a job with one cannot be deleted', async () => {
    assert.equal((await api('GET', `/jobs/${job.id}/follow-ups`, undefined, cookies.field)).status, 403, 'field users');
    assert.equal(
      (await api('GET', `/jobs/${job.id}/follow-ups`, undefined, cookies.outsider)).status,
      404,
      'another company',
    );
    assert.equal((await api('POST', `/jobs/${job.id}/follow-ups`, { survey: true }, cookies.outsider)).status, 404);
    const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: { ...manager, clientCommunications: false },
    });
    assert.equal(
      (await api('POST', `/jobs/${job.id}/follow-ups`, { survey: true }, cookies.office)).status,
      403,
      'without Client communications',
    );
    assert.equal(
      (await api('GET', `/jobs/${job.id}/follow-ups`, undefined, cookies.office)).status,
      200,
      'still sees them',
    );
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    for (const body of [
      {},
      { survey: 'yes' },
      { survey: true, message: { subject: 'Two\nlines', body: 'x' } },
      { survey: true, to: 'x@example.invalid' },
    ])
      assert.equal((await api('POST', `/jobs/${job.id}/follow-ups`, body)).status, 400, JSON.stringify(body));
    const removal = await api('DELETE', `/jobs/${job.id}`, {});
    assert.equal(removal.status, 409);
    assert.ok(
      removal.data.blockers.some((item) => /job follow-up/.test(item)),
      JSON.stringify(removal.data),
    );
  });

  await t.test('the Job Follow-Up Emails report lists the surveys, their scores and feedback', async () => {
    const report = await ok('GET', '/reports/job-follow-ups', undefined, cookies.office);
    assert.deepEqual(
      report.columns.map((column) => column.key),
      ['sentDate', 'job', 'question', 'score', 'comment', 'respondedDate', 'sentBy', 'status'],
    );
    const surveyed = await db.jobFollowUp.findMany({ where: { companyId: company.id, survey: true } });
    assert.equal(report.rows.length, surveyed.length, 'only follow-ups that asked the question');
    const answered = report.rows.find((row) => row.score !== null);
    assert.deepEqual(
      [
        answered.score,
        answered.comment,
        answered.jobId,
        answered.clientName,
        answered.sentBy,
        answered.status,
        answered.question,
      ],
      [9, 'Great crew, tidy work', job.id, `Mira Shah ${suffix}`, `office ${suffix}`, 'Sent', 'How did we do?'],
    );
    assert.deepEqual(report.summary, { sent: surveyed.length, answered: 1, averageScore: 9 });
    const today = report.rows[0].sentDate;
    assert.equal((await ok('GET', `/reports/job-follow-ups?from=${today}&to=${today}`)).rows.length, surveyed.length);
    assert.equal((await ok('GET', '/reports/job-follow-ups?from=2020-01-01&to=2020-01-31')).rows.length, 0);
    for (const query of [
      'from=2026-01-01',
      'from=2026-02-01&to=2026-01-01',
      'from=2026-02-30&to=2026-03-01',
      'status=SENT',
    ])
      assert.equal((await api('GET', `/reports/job-follow-ups?${query}`)).status, 400, query);
    const csv = await fetch(`${base}/reports/job-follow-ups/csv`, {
      headers: { Origin: origin, Cookie: cookies.office },
    });
    assert.equal(csv.status, 200);
    const lines = (await csv.text())
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    assert.equal(lines[0], '"Job follow-up emails report","Sent: All time","Asia/Kolkata"');
    assert.equal(
      lines[1],
      ['Client name', 'Sent', 'Job', 'Question', 'Score', 'Feedback', 'Answered', 'Sent by', 'Status']
        .map((cell) => `"${cell}"`)
        .join(','),
    );
    assert.ok(
      lines.some(
        (line) =>
          line.includes('"9","Great crew, tidy work"') && line.includes(`#${job.number} Spring hedge ${suffix}`),
      ),
      lines.join('\n'),
    );
    assert.equal((await api('GET', '/reports/job-follow-ups', undefined, cookies.field)).status, 403, 'field users');
    const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
    await ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, reports: false } });
    assert.equal(
      (await api('GET', '/reports/job-follow-ups', undefined, cookies.office)).status,
      403,
      'without Reports',
    );
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    assert.equal(
      (await ok('GET', '/reports/job-follow-ups', undefined, cookies.outsider)).rows.length,
      0,
      'another company sees none of these',
    );
  });
});
