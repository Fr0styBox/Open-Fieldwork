import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Amazon SES bounces and complaints through Amazon SNS. The SNS signing certificate
// is replaced by a key made here and handed to the service in place of the certificate fetch; no AWS service is
// contacted. The HTTP checks below all fail before any certificate would be fetched.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
const { EmailFeedbackService } = require('../../apps/api/dist/communications/email-feedback.js');
const {
  checkSnsEnvelope,
  emailFeedbackConfig,
  parseSnsMessage,
  snsStringToSign,
} = require('../../apps/api/dist/communications/email-feedback-policy.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Feedback-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const topic = 'arn:aws:sns:ap-south-1:123456789012:open-fieldwork-feedback-test';
const certUrl = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-test.pem';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const savedTopics = process.env.SES_FEEDBACK_TOPIC_ARNS;
let server,
  logs = '',
  company,
  other,
  admin,
  office,
  cookies = {},
  clients = {},
  contact,
  worker,
  feedback;
const delivered = [],
  fetched = { certificates: 0, confirmations: [] };
const http = {
  failCertificate: false,
  failConfirm: false,
  async certificate(url) {
    fetched.certificates++;
    if (this.failCertificate) throw new Error('unreachable');
    assert.equal(url, certUrl);
    return publicPem;
  },
  async confirm(url) {
    if (this.failConfirm) throw new Error('unreachable');
    fetched.confirmations.push(url);
  },
};

async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
async function deliver(eventId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
  return db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
}
const emailClient = (client, body = {}) =>
  ok('POST', `/clients/${client.id}/email`, {
    subject: `Feedback check ${suffix}`,
    message: 'Your visit is confirmed.',
    ...body,
  });

/** An SNS message signed with this suite's key, as SNS would sign it with its certificate's. */
function snsMessage(fields, at = new Date()) {
  const message = {
    MessageId: randomUUID(),
    TopicArn: topic,
    Message: '{}',
    Timestamp: at.toISOString(),
    SignatureVersion: '2',
    SigningCertURL: certUrl,
    ...fields,
  };
  message.Signature = sign('sha256', Buffer.from(snsStringToSign(message)), keys.privateKey).toString('base64');
  return message;
}
const notification = (ses, extra) =>
  snsMessage({
    Type: 'Notification',
    Subject: 'Amazon SES Email Event Notification',
    Message: JSON.stringify(ses),
    ...extra,
  });
const mailOf = (eventId) => ({
  timestamp: new Date().toISOString(),
  messageId: `0109019a-${randomUUID()}`,
  commonHeaders: { messageId: `<outbox-${eventId}@open-fieldwork.invalid>` },
});
const bounce = (eventId, recipients, bounceType = 'Permanent') => ({
  notificationType: 'Bounce',
  mail: eventId ? mailOf(eventId) : { timestamp: new Date().toISOString(), messageId: 'x', commonHeaders: {} },
  bounce: {
    bounceType,
    bounceSubType: bounceType === 'Permanent' ? 'General' : 'MailboxFull',
    timestamp: new Date().toISOString(),
    bouncedRecipients: recipients.map((emailAddress) => ({ emailAddress })),
  },
});
const receive = (message, headers = {}) =>
  feedback.receive(Buffer.from(JSON.stringify(message)), { 'x-amz-sns-message-type': message.Type, ...headers });
/**
 * Every message posted to the spawned API must be refused before a certificate would be fetched (the spawned server has
 * the real certificate fetch), so each one is checked here first with the same rules.
 */
function refusedBeforeFetch(body, headers) {
  const raw = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  assert.throws(
    () =>
      checkSnsEnvelope(
        parseSnsMessage(raw, headers['x-amz-sns-message-type']),
        emailFeedbackConfig({ SES_FEEDBACK_TOPIC_ARNS: topic }),
        new Date(),
      ),
    'this message would reach the certificate fetch',
  );
}
const webhook = (body, headers = {}) => (
  refusedBeforeFetch(body, { 'x-amz-sns-message-type': 'Notification', ...headers }),
  fetch(`${base}/webhooks/email/ses`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'x-amz-sns-message-type': 'Notification', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }).then(async (response) => ({ status: response.status, data: await response.json().catch(() => null) }))
);

before(async () => {
  company = await db.company.create({
    data: { name: `Email feedback verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  // A second company, so feedback that names no known email is never assigned by the one-company rule here.
  other = await db.company.create({
    data: { name: `Email feedback other ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  admin = await db.user.create({
    data: {
      name: 'feedback-admin',
      role: 'ADMIN',
      companyId: company.id,
      active: true,
      passwordHash,
      email: `feedback-admin-${suffix}@example.invalid`,
    },
  });
  office = await db.user.create({
    data: {
      name: 'feedback-office',
      role: 'OFFICE',
      companyId: company.id,
      active: true,
      passwordHash,
      email: `feedback-office-${suffix}@example.invalid`,
    },
  });
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', SES_FEEDBACK_TOPIC_ARNS: topic },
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
    if (server.exitCode !== null) throw new Error(`Feedback API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Feedback API readiness failed: ${logs}`);
  for (const [key, user] of [
    ['admin', admin],
    ['office', office],
  ]) {
    const login = await fetch(base + '/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password }),
    });
    assert.equal(login.status, 201);
    cookies[key] = login.headers.get('set-cookie').split(';')[0];
  }
  clients.gone = await ok('POST', '/clients', {
    name: `Bouncing client ${suffix}`,
    email: `fb-gone-${suffix}@example.invalid`,
  });
  clients.kept = await ok('POST', '/clients', {
    name: `Kept client ${suffix}`,
    email: `fb-kept-${suffix}@example.invalid`,
  });
  contact = await ok('POST', `/clients/${clients.kept.id}/contacts`, {
    name: 'Accounts',
    email: `fb-accounts-${suffix}@example.invalid`,
  });
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  process.env.SES_FEEDBACK_TOPIC_ARNS = topic;
  feedback = new EmailFeedbackService(db, http);
});
after(async () => {
  if (savedTopics === undefined) delete process.env.SES_FEEDBACK_TOPIC_ARNS;
  else process.env.SES_FEEDBACK_TOPIC_ARNS = savedTopics;
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: { in: ['PENDING', 'NEEDS_CONFIGURATION'] } },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

test('email feedback: SES bounces and complaints through SNS suppress addresses until an administrator lifts them', async (t) => {
  await t.test(
    'the webhook accepts only server-to-server text/plain SNS messages that pass the checks; nothing is fetched for refused ones',
    async () => {
      const valid = notification(bounce(null, [`fb-x-${suffix}@example.invalid`]));
      assert.deepEqual(await webhook('not json').then((r) => [r.status, r.data.code]), [400, 'BAD_WEBHOOK']);
      assert.equal(
        (await webhook({ ...valid, TopicArn: 'arn:aws:sns:ap-south-1:123456789012:someone-else' })).data.code,
        'UNKNOWN_TOPIC',
      );
      assert.equal(
        (await webhook({ ...valid, TopicArn: 'arn:aws:sns:ap-south-1:123456789012:someone-else' })).status,
        403,
      );
      assert.deepEqual(
        await webhook(
          snsMessage(
            { Type: 'Notification', Message: JSON.stringify(bounce(null, ['a@example.invalid'])) },
            new Date(Date.now() - 2 * 60 * 60_000),
          ),
        ).then((r) => [r.status, r.data.code]),
        [400, 'BAD_SIGNATURE'],
        'a stale message',
      );
      assert.deepEqual(
        await webhook({ ...valid, SigningCertURL: 'https://attacker.example/cert.pem' }).then((r) => [
          r.status,
          r.data.code,
        ]),
        [400, 'BAD_SIGNATURE'],
        'a certificate outside SNS',
      );
      assert.deepEqual(await webhook({ ...valid, SignatureVersion: '3' }).then((r) => [r.status, r.data.code]), [
        400,
        'BAD_SIGNATURE',
      ]);
      assert.deepEqual(
        await webhook(valid, { 'x-amz-sns-message-type': 'SubscriptionConfirmation' }).then((r) => [
          r.status,
          r.data.code,
        ]),
        [400, 'BAD_WEBHOOK'],
        'the header type must match',
      );
      // Raw message delivery has no envelope and no signature.
      assert.deepEqual(await webhook(bounce(null, ['a@example.invalid'])).then((r) => [r.status, r.data.code]), [
        400,
        'BAD_WEBHOOK',
      ]);
      // text/plain is accepted only here; elsewhere a mutation still needs application/json and a trusted Origin.
      assert.equal(
        (
          await api('POST', '/clients', JSON.stringify({ name: 'Plain' }), cookies.admin, {
            'Content-Type': 'text/plain',
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${base}/clients`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain', Cookie: cookies.admin },
            body: '{}',
          })
        ).status,
        403,
      );
      assert.equal(await db.emailFeedbackEvent.count({ where: { providerEventId: valid.MessageId } }), 0);
    },
  );

  await t.test('a service without SES_FEEDBACK_TOPIC_ARNS answers that feedback is not set up', async () => {
    delete process.env.SES_FEEDBACK_TOPIC_ARNS;
    try {
      await assert.rejects(
        new EmailFeedbackService(db, http).receive(Buffer.from('{}'), {}),
        (error) => error.getStatus() === 503 && error.getResponse().code === 'EMAIL_FEEDBACK_NOT_CONFIGURED',
      );
    } finally {
      process.env.SES_FEEDBACK_TOPIC_ARNS = topic;
    }
  });

  let goneEvent, suppression;
  await t.test(
    "a permanent bounce of a sent email suppresses the address once, for that email's company, with an audit entry",
    async () => {
      const queued = await emailClient(clients.gone);
      goneEvent = await deliver(queued.eventId);
      assert.equal(goneEvent.status, 'DELIVERED_LOCAL');
      const message = notification(bounce(goneEvent.id, [`FB-Gone-${suffix}@Example.invalid`]));
      assert.deepEqual(await receive(message), { received: true, kind: 'BOUNCE', suppressed: 1 });
      assert.deepEqual(await receive(message), { received: true, duplicate: true }, 'SNS may deliver a message twice');
      const recorded = await db.emailFeedbackEvent.findFirstOrThrow({ where: { providerEventId: message.MessageId } });
      assert.deepEqual(
        [recorded.kind, recorded.detail, recorded.recipients, recorded.companyId, recorded.outboxEventId],
        ['BOUNCE', 'PERMANENT/General', [`fb-gone-${suffix}@example.invalid`], company.id, goneEvent.id],
      );
      assert.match(recorded.payloadSha256, /^[0-9a-f]{64}$/);
      suppression = await db.emailSuppression.findFirstOrThrow({
        where: { companyId: company.id, address: `fb-gone-${suffix}@example.invalid` },
      });
      assert.deepEqual(
        [suppression.reason, suppression.feedbackEventId, suppression.liftedAt],
        ['HARD_BOUNCE', recorded.id, null],
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'email.suppressed', entityId: suppression.id },
      });
      assert.deepEqual(
        [
          audit.actorId,
          audit.metadata.reason,
          audit.metadata.outboxEventId,
          JSON.stringify(audit.metadata).includes('@'),
        ],
        [null, 'HARD_BOUNCE', goneEvent.id, false],
      );
      // A second bounce for the same address records the feedback without a second suppression.
      assert.deepEqual(await receive(notification(bounce(goneEvent.id, [`fb-gone-${suffix}@example.invalid`]))), {
        received: true,
        kind: 'BOUNCE',
        suppressed: 0,
      });
      assert.equal(
        await db.emailSuppression.count({
          where: { companyId: company.id, address: `fb-gone-${suffix}@example.invalid` },
        }),
        1,
      );
      // The client's Communication tab shows the bounce on that email.
      const tab = await ok('GET', `/clients/${clients.gone.id}/communications`);
      const row = tab.items.find((item) => item.id === goneEvent.id);
      assert.deepEqual(
        row.feedback.map((entry) => [entry.kind, entry.detail, entry.recipients]),
        [
          ['BOUNCE', 'PERMANENT/General', [`fb-gone-${suffix}@example.invalid`]],
          ['BOUNCE', 'PERMANENT/General', [`fb-gone-${suffix}@example.invalid`]],
        ],
      );
      assert.ok(row.feedback.every((entry) => !Number.isNaN(Date.parse(entry.occurredAt))));
    },
  );

  let refusedId;
  await t.test(
    'a suppressed address is not emailed: alone, the email needs attention; with others, only they get it',
    async () => {
      const before = delivered.length;
      const queued = await emailClient(clients.gone);
      const refused = await deliver(queued.eventId);
      assert.deepEqual(
        [refused.status, refused.lastError, delivered.length],
        ['NEEDS_CONFIGURATION', 'RECIPIENT_SUPPRESSED', before],
      );
      refusedId = refused.id;
      const tab = await ok('GET', `/clients/${clients.gone.id}/communications`);
      assert.equal(tab.items.find((item) => item.id === refused.id).error, 'RECIPIENT_SUPPRESSED');
      // A complaint about the contact's copy suppresses only the contact; the client is still emailed.
      const both = await emailClient(clients.kept, { contactIds: [contact.id] });
      const sent = await deliver(both.eventId);
      assert.equal(sent.status, 'DELIVERED_LOCAL');
      assert.deepEqual(delivered.at(-1).to, [
        `fb-kept-${suffix}@example.invalid`,
        `fb-accounts-${suffix}@example.invalid`,
      ]);
      assert.deepEqual(
        await receive(
          notification({
            notificationType: 'Complaint',
            mail: mailOf(sent.id),
            complaint: {
              complaintFeedbackType: 'abuse',
              timestamp: new Date().toISOString(),
              complainedRecipients: [{ emailAddress: `fb-accounts-${suffix}@example.invalid` }],
            },
          }),
        ),
        { received: true, kind: 'COMPLAINT', suppressed: 1 },
      );
      const again = await deliver((await emailClient(clients.kept, { contactIds: [contact.id] })).eventId);
      assert.equal(again.status, 'DELIVERED_LOCAL');
      assert.deepEqual(
        delivered.at(-1).to,
        [`fb-kept-${suffix}@example.invalid`],
        'the complaining contact is left out',
      );
      const copy = await db.sentEmail.findFirst({ where: { outboxId: again.id } });
      if (copy)
        assert.ok(
          !JSON.stringify(copy.recipients ?? copy).includes(`fb-accounts-${suffix}`),
          'the kept copy names only who got it',
        );
    },
  );

  await t.test(
    'soft bounces, "not-spam" complaints and deliveries are recorded without suppressing; unknown emails are not assigned',
    async () => {
      const sent = await deliver((await emailClient(clients.kept)).eventId);
      const kept = `fb-kept-${suffix}@example.invalid`;
      assert.deepEqual(await receive(notification(bounce(sent.id, [kept], 'Transient'))), {
        received: true,
        kind: 'BOUNCE',
        suppressed: 0,
      });
      assert.deepEqual(
        await receive(
          notification({
            notificationType: 'Complaint',
            mail: mailOf(sent.id),
            complaint: { complaintFeedbackType: 'not-spam', complainedRecipients: [{ emailAddress: kept }] },
          }),
        ),
        { received: true, kind: 'COMPLAINT', suppressed: 0 },
      );
      assert.deepEqual(
        await receive(
          notification({
            notificationType: 'Delivery',
            mail: mailOf(sent.id),
            delivery: { timestamp: new Date().toISOString(), recipients: [kept] },
          }),
        ),
        { received: true, kind: 'DELIVERY', suppressed: 0 },
      );
      assert.deepEqual(await receive(notification({ eventType: 'Open', mail: mailOf(sent.id) })), {
        received: true,
        kind: 'OTHER',
        suppressed: 0,
      });
      assert.equal(await db.emailSuppression.count({ where: { companyId: company.id, address: kept } }), 0);
      const unknown = notification(bounce(null, [`fb-unknown-${suffix}@example.invalid`]));
      assert.deepEqual(await receive(unknown), { received: true, kind: 'BOUNCE', suppressed: 0 });
      const row = await db.emailFeedbackEvent.findFirstOrThrow({ where: { providerEventId: unknown.MessageId } });
      assert.deepEqual([row.companyId, row.outboxEventId], [null, null]);
      // An email of another company is never matched to this one.
      const foreign = await db.outboxEvent.create({
        data: { companyId: other.id, type: 'client.general_email', payload: { clientId: 'none' }, status: 'CANCELED' },
      });
      assert.deepEqual(await receive(notification(bounce(foreign.id, [`fb-foreign-${suffix}@example.invalid`]))), {
        received: true,
        kind: 'BOUNCE',
        suppressed: 1,
      });
      assert.equal(
        await db.emailSuppression.count({
          where: { companyId: company.id, address: `fb-foreign-${suffix}@example.invalid` },
        }),
        0,
      );
      assert.equal(
        await db.emailSuppression.count({
          where: { companyId: other.id, address: `fb-foreign-${suffix}@example.invalid` },
        }),
        1,
      );
    },
  );

  await t.test('signatures, certificates and subscription confirmations', async () => {
    const forged = notification(bounce(goneEvent.id, [`fb-kept-${suffix}@example.invalid`]));
    await assert.rejects(
      receive({ ...forged, Message: forged.Message.replace('Permanent', 'Permanent ') }),
      (error) => error.code === 'BAD_SIGNATURE',
    );
    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const wrong = { ...forged, MessageId: randomUUID() };
    wrong.Signature = sign('sha256', Buffer.from(snsStringToSign(wrong)), otherKey.privateKey).toString('base64');
    await assert.rejects(receive(wrong), (error) => error.code === 'BAD_SIGNATURE');
    // A certificate that cannot be fetched asks SNS to retry (503), and nothing is recorded.
    const fresh = new EmailFeedbackService(db, http);
    http.failCertificate = true;
    try {
      await assert.rejects(
        fresh.receive(Buffer.from(JSON.stringify(forged)), { 'x-amz-sns-message-type': 'Notification' }),
        (error) => error.getStatus() === 503 && error.getResponse().code === 'SNS_CERTIFICATE_UNAVAILABLE',
      );
    } finally {
      http.failCertificate = false;
    }
    assert.equal(await db.emailFeedbackEvent.count({ where: { providerEventId: forged.MessageId } }), 0);
    const before = fetched.certificates;
    await receive(notification({ eventType: 'Open', mail: mailOf(goneEvent.id) }));
    assert.equal(fetched.certificates, before, 'the certificate is fetched once and kept');
    const confirm = `https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic)}&Token=${randomUUID()}`;
    const subscription = snsMessage({
      Type: 'SubscriptionConfirmation',
      Message: 'You have chosen to subscribe to the topic.',
      SubscribeURL: confirm,
      Token: 'token-1',
    });
    http.failConfirm = true;
    try {
      await assert.rejects(
        receive(subscription),
        (error) => error.getStatus() === 503 && error.getResponse().code === 'SNS_CONFIRM_FAILED',
      );
    } finally {
      http.failConfirm = false;
    }
    assert.equal(
      await db.emailFeedbackEvent.count({ where: { providerEventId: subscription.MessageId } }),
      0,
      'a failed confirmation can be tried again',
    );
    assert.deepEqual(await receive(subscription), { received: true, subscription: 'CONFIRMED' });
    assert.deepEqual(fetched.confirmations, [confirm]);
    assert.deepEqual(await receive(subscription), { received: true, duplicate: true });
    assert.equal(fetched.confirmations.length, 1, 'a repeated confirmation is not fetched again');
    await assert.rejects(
      receive(
        snsMessage({
          Type: 'SubscriptionConfirmation',
          Message: 'x',
          SubscribeURL: 'https://attacker.example/?Action=ConfirmSubscription',
          Token: 't',
        }),
      ),
      (error) => error.code === 'BAD_MESSAGE',
    );
    const row = await db.emailFeedbackEvent.findFirstOrThrow({ where: { providerEventId: subscription.MessageId } });
    assert.deepEqual([row.kind, row.detail, row.companyId, row.recipients], ['SUBSCRIPTION', 'CONFIRMED', null, []]);
  });

  await t.test(
    'administrators see the suppressed addresses and recent feedback, and lift one with a reason (audited); then the email can be retried',
    async () => {
      assert.equal((await api('GET', '/email-deliverability', undefined, cookies.office)).status, 403);
      const overview = await ok('GET', '/email-deliverability');
      assert.deepEqual(
        [overview.feedback.configured, overview.feedback.topics, overview.feedback.subscription.state],
        [true, 1, 'CONFIRMED'],
      );
      assert.ok(!JSON.stringify(overview).includes('123456789012'), 'the topic itself is not shown');
      const listed = overview.suppressions.find((row) => row.id === suppression.id);
      assert.deepEqual(
        [listed.address, listed.reason, listed.detail, listed.outboxEventId, listed.lifted],
        [`fb-gone-${suffix}@example.invalid`, 'HARD_BOUNCE', 'PERMANENT/General', goneEvent.id, null],
      );
      assert.ok(
        overview.suppressions.every((row) => !row.address.startsWith('fb-foreign-')),
        "another company's suppressions are not shown",
      );
      assert.ok(
        overview.events.some((row) => row.kind === 'DELIVERY') &&
          overview.events.every((row) => ['BOUNCE', 'COMPLAINT', 'DELIVERY'].includes(row.kind)),
      );
      assert.equal(
        (
          await api(
            'POST',
            `/email-deliverability/suppressions/${suppression.id}/lift`,
            { reason: 'Mailbox fixed' },
            cookies.office,
          )
        ).status,
        403,
      );
      assert.equal(
        (await api('POST', `/email-deliverability/suppressions/${suppression.id}/lift`, { reason: '   ' })).status,
        400,
      );
      assert.equal(
        (await api('POST', `/email-deliverability/suppressions/${suppression.id}/lift`, { reason: 'x', extra: true }))
          .status,
        400,
      );
      const foreign = await db.emailSuppression.findFirstOrThrow({
        where: { companyId: other.id, address: `fb-foreign-${suffix}@example.invalid` },
      });
      assert.equal(
        (await api('POST', `/email-deliverability/suppressions/${foreign.id}/lift`, { reason: 'Not ours' })).status,
        404,
      );
      const lifted = await ok('POST', `/email-deliverability/suppressions/${suppression.id}/lift`, {
        reason: '  The client fixed their mailbox  ',
      });
      assert.deepEqual([lifted.lifted.by, lifted.lifted.reason], ['feedback-admin', 'The client fixed their mailbox']);
      assert.equal(
        (await api('POST', `/email-deliverability/suppressions/${suppression.id}/lift`, { reason: 'Again' })).data.code,
        'ALREADY_LIFTED',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'email.suppression_lifted', entityId: suppression.id },
      });
      assert.equal(audit.actorId, admin.id);
      await ok('POST', `/communications/${refusedId}/retry`, {});
      const retried = await deliver(refusedId);
      assert.deepEqual(
        [retried.status, delivered.at(-1).to],
        ['DELIVERED_LOCAL', [`fb-gone-${suffix}@example.invalid`]],
      );
      // A new permanent bounce suppresses the address again; the lifted row stays as history.
      assert.deepEqual(await receive(notification(bounce(retried.id, [`fb-gone-${suffix}@example.invalid`]))), {
        received: true,
        kind: 'BOUNCE',
        suppressed: 1,
      });
      const rows = await db.emailSuppression.findMany({
        where: { companyId: company.id, address: `fb-gone-${suffix}@example.invalid` },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        rows.map((row) => !!row.liftedAt),
        [true, false],
      );
    },
  );
});
