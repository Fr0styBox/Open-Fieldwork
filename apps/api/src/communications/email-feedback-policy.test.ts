import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  addressOf,
  certificateUrlAllowed,
  checkSnsEnvelope,
  emailFeedbackConfig,
  parseSnsMessage,
  readSesNotification,
  snsSignatureValid,
  snsStringToSign,
  subscribeUrlAllowed,
  SnsMessageError,
  type SnsMessage,
} from './email-feedback-policy';

// Amazon SES bounces and complaints through Amazon SNS. The SNS certificate is
// replaced by a key made here: the checks are the same, and no AWS service is contacted.
const topic = 'arn:aws:sns:ap-south-1:123456789012:open-fieldwork-ses-feedback';
const config = emailFeedbackConfig({ SES_FEEDBACK_TOPIC_ARNS: topic });
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const now = new Date('2026-10-20T12:00:00.000Z');
function signed(
  fields: Partial<SnsMessage> & { Type: SnsMessage['Type'] },
  version: '1' | '2' = '2',
  at = now,
): SnsMessage {
  const message = {
    MessageId: 'b1d4c3e2-0000-4000-8000-000000000001',
    TopicArn: topic,
    Message: '{}',
    Timestamp: at.toISOString(),
    SignatureVersion: version,
    SigningCertURL: 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0000000000000000000000.pem',
    Signature: '',
    ...fields,
  } as SnsMessage;
  message.Signature = sign(
    version === '2' ? 'sha256' : 'sha1',
    Buffer.from(snsStringToSign(message)),
    keys.privateKey,
  ).toString('base64');
  return message;
}
const raw = (message: object) => Buffer.from(JSON.stringify(message));
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof SnsMessageError ? error.code : String(error);
  }
  return 'NO_ERROR';
};

test('email feedback settings: off when unset; only well-formed SNS topic ARNs; a wrong value stops start-up', () => {
  assert.deepEqual(emailFeedbackConfig({}), { enabled: false, topicArns: [] });
  assert.deepEqual(
    emailFeedbackConfig({
      SES_FEEDBACK_TOPIC_ARNS: ` ${topic}, ${topic} ,arn:aws-us-gov:sns:us-gov-west-1:123456789012:b`,
    }).topicArns,
    [topic, 'arn:aws-us-gov:sns:us-gov-west-1:123456789012:b'],
  );
  for (const wrong of [
    'open-fieldwork-ses-feedback',
    'arn:aws:sqs:ap-south-1:123456789012:q',
    'arn:aws:sns:ap-south-1:1234:t',
    'arn:aws:sns:ap-south-1:123456789012:bad topic',
  ])
    assert.throws(() => emailFeedbackConfig({ SES_FEEDBACK_TOPIC_ARNS: wrong }), /SES_FEEDBACK_TOPIC_ARNS/);
});

test('SNS messages: read strictly, signed with SignatureVersion 1 or 2, from a configured topic, fresh, with an SNS certificate address', () => {
  for (const version of ['1', '2'] as const) {
    const message = signed({ Type: 'Notification', Subject: 'Amazon SES Email Event Notification' }, version);
    const read = parseSnsMessage(raw(message), 'Notification');
    assert.doesNotThrow(() => checkSnsEnvelope(read, config, now));
    assert.equal(snsSignatureValid(read, publicPem), true, `version ${version}`);
    assert.equal(
      snsSignatureValid({ ...read, Message: '{"changed":true}' }, publicPem),
      false,
      'a changed message fails',
    );
  }
  const noSubject = signed({ Type: 'Notification' });
  assert.equal(
    snsSignatureValid(parseSnsMessage(raw(noSubject), undefined), publicPem),
    true,
    'Subject is signed only when present',
  );
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString();
  assert.equal(snsSignatureValid(noSubject, other), false, 'another key fails');
  assert.equal(snsSignatureValid(noSubject, 'not a certificate'), false);
  assert.equal(
    code(() => parseSnsMessage(Buffer.from('not json'), undefined)),
    'BAD_MESSAGE',
  );
  assert.equal(
    code(() => parseSnsMessage(raw({ ...noSubject, Type: 'Other' }), undefined)),
    'BAD_MESSAGE',
  );
  assert.equal(
    code(() => parseSnsMessage(raw(noSubject), 'SubscriptionConfirmation')),
    'BAD_MESSAGE',
    'the header type must match',
  );
  assert.equal(
    code(() => parseSnsMessage(raw({ ...noSubject, SignatureVersion: '3' }), undefined)),
    'BAD_SIGNATURE',
  );
  // Raw message delivery has no envelope and no signature.
  assert.equal(
    code(() => parseSnsMessage(raw({ notificationType: 'Bounce' }), undefined)),
    'BAD_MESSAGE',
  );
  assert.equal(
    code(() => parseSnsMessage(Buffer.alloc(256 * 1024 + 1, 32), undefined)),
    'BAD_MESSAGE',
  );
  assert.equal(
    code(() =>
      checkSnsEnvelope({ ...noSubject, TopicArn: 'arn:aws:sns:ap-south-1:123456789012:someone-else' }, config, now),
    ),
    'UNKNOWN_TOPIC',
  );
  assert.equal(
    code(() =>
      checkSnsEnvelope(signed({ Type: 'Notification' }, '2', new Date(now.getTime() - 61 * 60_000)), config, now),
    ),
    'STALE',
  );
  assert.equal(
    code(() =>
      checkSnsEnvelope(signed({ Type: 'Notification' }, '2', new Date(now.getTime() + 6 * 60_000)), config, now),
    ),
    'STALE',
  );
  assert.equal(
    code(() => checkSnsEnvelope({ ...noSubject, SigningCertURL: 'https://attacker.example/cert.pem' }, config, now)),
    'BAD_SIGNATURE',
  );
});

test("SNS addresses: certificates and confirmations only at an SNS host over HTTPS; confirmation at the topic's region", () => {
  for (const ok of [
    'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem',
    'https://sns.cn-north-1.amazonaws.com.cn/SimpleNotificationService-abc.pem',
    'https://sns.us-gov-west-1.amazonaws.com/a.pem',
  ])
    assert.equal(certificateUrlAllowed(ok), true, ok);
  for (const wrong of [
    'http://sns.ap-south-1.amazonaws.com/a.pem',
    'https://sns.ap-south-1.amazonaws.com.attacker.example/a.pem',
    'https://sns.ap-south-1.amazonaws.com:8443/a.pem',
    'https://user@sns.ap-south-1.amazonaws.com/a.pem',
    'https://sns.ap-south-1.amazonaws.com/a.txt',
    'https://s3.amazonaws.com/a.pem',
    'not a url',
  ])
    assert.equal(certificateUrlAllowed(wrong), false, wrong);
  const confirm = `https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic)}&Token=abc`;
  assert.equal(subscribeUrlAllowed(confirm, topic), true);
  assert.equal(
    subscribeUrlAllowed(confirm.replace('ap-south-1.amazonaws', 'us-east-1.amazonaws'), topic),
    false,
    'another region',
  );
  assert.equal(subscribeUrlAllowed(confirm.replace('ConfirmSubscription', 'Unsubscribe'), topic), false);
  assert.equal(subscribeUrlAllowed(confirm, 'arn:aws:sns:ap-south-1:123456789012:other'), false, 'another topic');
  const subscription = signed({ Type: 'SubscriptionConfirmation', SubscribeURL: confirm, Token: 'abc' });
  assert.equal(snsSignatureValid(parseSnsMessage(raw(subscription), 'SubscriptionConfirmation'), publicPem), true);
  assert.doesNotThrow(() => checkSnsEnvelope(subscription, config, now));
  assert.equal(
    code(() =>
      checkSnsEnvelope(
        { ...subscription, SubscribeURL: 'https://attacker.example/?Action=ConfirmSubscription' },
        config,
        now,
      ),
    ),
    'BAD_MESSAGE',
  );
  assert.equal(
    code(() => parseSnsMessage(raw({ ...subscription, Token: undefined }), undefined)),
    'BAD_MESSAGE',
  );
});

test('SES notifications: permanent bounces and complaints suppress, soft bounces and "not-spam" do not; the outbox email is found by its Message-ID', () => {
  const mail = {
    timestamp: '2026-10-20T11:58:00.000Z',
    messageId: '0109019a-ses-id',
    commonHeaders: { messageId: '<outbox-cmh1x2y3z0000abcd@open-fieldwork.example>' },
  };
  assert.deepEqual(
    readSesNotification(
      JSON.stringify({
        notificationType: 'Bounce',
        mail,
        bounce: {
          bounceType: 'Permanent',
          bounceSubType: 'General',
          timestamp: '2026-10-20T11:59:00.000Z',
          bouncedRecipients: [
            { emailAddress: 'Gone <GONE@Example.invalid>' },
            { emailAddress: 'gone@example.invalid' },
            { emailAddress: 'not an address' },
          ],
        },
      }),
      now,
    ),
    {
      kind: 'BOUNCE',
      detail: 'PERMANENT/General',
      recipients: ['gone@example.invalid'],
      suppress: true,
      outboxEventId: 'cmh1x2y3z0000abcd',
      occurredAt: new Date('2026-10-20T11:59:00.000Z'),
    },
  );
  const soft = readSesNotification(
    JSON.stringify({
      eventType: 'Bounce',
      mail,
      bounce: {
        bounceType: 'Transient',
        bounceSubType: 'MailboxFull',
        bouncedRecipients: [{ emailAddress: 'full@example.invalid' }],
      },
    }),
    now,
  );
  assert.deepEqual(
    [soft.kind, soft.detail, soft.suppress, soft.occurredAt.toISOString()],
    ['BOUNCE', 'TRANSIENT/MailboxFull', false, now.toISOString()],
  );
  const complaint = readSesNotification(
    JSON.stringify({
      notificationType: 'Complaint',
      mail: { headers: [{ name: 'Message-ID', value: '<outbox-evt_42@open-fieldwork.example>' }] },
      complaint: { complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: 'angry@example.invalid' }] },
    }),
    now,
  );
  assert.deepEqual(
    [complaint.kind, complaint.detail, complaint.suppress, complaint.outboxEventId, complaint.recipients],
    ['COMPLAINT', 'abuse', true, 'evt_42', ['angry@example.invalid']],
  );
  assert.equal(
    readSesNotification(
      JSON.stringify({
        notificationType: 'Complaint',
        complaint: { complaintFeedbackType: 'not-spam', complainedRecipients: [{ emailAddress: 'a@example.invalid' }] },
      }),
      now,
    ).suppress,
    false,
  );
  const delivered = readSesNotification(
    JSON.stringify({ notificationType: 'Delivery', mail, delivery: { recipients: ['ok@example.invalid'] } }),
    now,
  );
  assert.deepEqual(
    [delivered.kind, delivered.suppress, delivered.recipients],
    ['DELIVERY', false, ['ok@example.invalid']],
  );
  const opened = readSesNotification(
    JSON.stringify({
      eventType: 'Open',
      mail: { messageId: 'x', commonHeaders: { messageId: '<someone-else@example.invalid>' } },
    }),
    now,
  );
  assert.deepEqual([opened.kind, opened.suppress, opened.outboxEventId, opened.recipients], ['OTHER', false, null, []]);
  const many = readSesNotification(
    JSON.stringify({
      notificationType: 'Bounce',
      bounce: {
        bounceType: 'Permanent',
        bouncedRecipients: Array.from({ length: 60 }, (_, i) => ({ emailAddress: `r${i}@example.invalid` })),
      },
    }),
    now,
  );
  assert.equal(many.recipients.length, 50, 'at most 50 recipients are kept');
  assert.equal(
    code(() => readSesNotification('not json', now)),
    'BAD_MESSAGE',
  );
  assert.deepEqual(
    [
      addressOf('Asha <Asha@Example.invalid>'),
      addressOf('a@b'),
      addressOf('two@a.invalid, three@b.invalid'),
      addressOf(7),
    ],
    ['asha@example.invalid', 'a@b', null, null],
  );
});
