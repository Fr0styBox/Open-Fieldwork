import { createPublicKey, verify } from 'node:crypto';

/**
 * Bounces and complaints reported by Amazon SES through Amazon SNS. Pure rules only: the configuration, the SNS
 * message checks (verified by signature, fresh, from a configured topic) and the reading of an SES notification. No
 * network here.
 */

/** SNS topic ARNs whose messages are accepted, from SES_FEEDBACK_TOPIC_ARNS (comma-separated). */
export type EmailFeedbackConfig = { enabled: boolean; topicArns: string[] };
const TOPIC_ARN = /^arn:aws(?:-cn|-us-gov)?:sns:[a-z]{2}(?:-[a-z]+)+-\d:\d{12}:[A-Za-z0-9_-]{1,256}$/;
export function emailFeedbackConfig(env: NodeJS.ProcessEnv = process.env): EmailFeedbackConfig {
  const topicArns = [
    ...new Set(
      (env.SES_FEEDBACK_TOPIC_ARNS ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  const wrong = topicArns.find((arn) => !TOPIC_ARN.test(arn));
  // A wrong value stops start-up, as a wrong maps or payments setting does: feedback would otherwise be lost silently.
  if (wrong !== undefined)
    throw new Error(
      'SES_FEEDBACK_TOPIC_ARNS must be comma-separated SNS topic ARNs (arn:aws:sns:<region>:<account>:<topic>)',
    );
  if (topicArns.length > 10) throw new Error('SES_FEEDBACK_TOPIC_ARNS accepts at most 10 topics');
  return { enabled: topicArns.length > 0, topicArns };
}
export const topicRegion = (arn: string) => arn.split(':')[3];

/** Messages older than an hour, or more than five minutes ahead, are refused (SNS retries well within an hour). */
export const SNS_MAX_AGE_MS = 60 * 60_000;
export const SNS_MAX_SKEW_MS = 5 * 60_000;

export type SnsType = 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
export type SnsMessage = {
  Type: SnsType;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: '1' | '2';
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};
export class SnsMessageError extends Error {
  constructor(readonly code: 'BAD_MESSAGE' | 'UNKNOWN_TOPIC' | 'BAD_SIGNATURE' | 'STALE') {
    super(code);
  }
}

const text = (value: unknown, max: number) => typeof value === 'string' && value.length >= 1 && value.length <= max;
/** The SNS envelope, read strictly. Raw message delivery (no envelope, no signature) is refused. */
export function parseSnsMessage(raw: Buffer, headerType: string | string[] | undefined): SnsMessage {
  if (raw.length > 256 * 1024) throw new SnsMessageError('BAD_MESSAGE');
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new SnsMessageError('BAD_MESSAGE');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SnsMessageError('BAD_MESSAGE');
  const type = body.Type;
  if (type !== 'Notification' && type !== 'SubscriptionConfirmation' && type !== 'UnsubscribeConfirmation')
    throw new SnsMessageError('BAD_MESSAGE');
  if (headerType !== undefined && headerType !== type) throw new SnsMessageError('BAD_MESSAGE');
  const required = {
    MessageId: 200,
    TopicArn: 400,
    Message: 200_000,
    Timestamp: 40,
    Signature: 2000,
    SigningCertURL: 400,
  };
  for (const [key, max] of Object.entries(required))
    if (!text(body[key], max)) throw new SnsMessageError('BAD_MESSAGE');
  if (body.SignatureVersion !== '1' && body.SignatureVersion !== '2') throw new SnsMessageError('BAD_SIGNATURE');
  if (body.Subject !== undefined && body.Subject !== null && !text(body.Subject, 200))
    throw new SnsMessageError('BAD_MESSAGE');
  if (type !== 'Notification' && (!text(body.SubscribeURL, 2000) || !text(body.Token, 2000)))
    throw new SnsMessageError('BAD_MESSAGE');
  return body as unknown as SnsMessage;
}

/** The exact string SNS signs, per message type (AWS "Verifying the signatures of Amazon SNS messages"). */
export function snsStringToSign(message: SnsMessage) {
  const keys =
    message.Type === 'Notification'
      ? [
          'Message',
          'MessageId',
          ...(typeof message.Subject === 'string' ? ['Subject'] : []),
          'Timestamp',
          'TopicArn',
          'Type',
        ]
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys.map((key) => `${key}\n${(message as Record<string, unknown>)[key]}\n`).join('');
}

const SNS_HOST = /^sns\.[a-z]{2}(?:-[a-z]+)+-\d\.amazonaws\.com(?:\.cn)?$/;
/** The signing certificate comes only from an SNS host over HTTPS, as a .pem file. */
export function certificateUrlAllowed(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    !url.username &&
    !url.password &&
    SNS_HOST.test(url.hostname) &&
    /^\/[A-Za-z0-9._/-]+\.pem$/.test(url.pathname)
  );
}
/** A subscription is confirmed only at the topic's own regional SNS host, with ConfirmSubscription. */
export function subscribeUrlAllowed(value: string, topicArn: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    !url.username &&
    !url.password &&
    SNS_HOST.test(url.hostname) &&
    url.hostname.split('.')[1] === topicRegion(topicArn) &&
    url.searchParams.get('Action') === 'ConfirmSubscription' &&
    url.searchParams.get('TopicArn') === topicArn
  );
}

/** Topic, freshness and certificate address: checked before anything is fetched. */
export function checkSnsEnvelope(message: SnsMessage, config: EmailFeedbackConfig, now: Date) {
  if (!config.topicArns.includes(message.TopicArn)) throw new SnsMessageError('UNKNOWN_TOPIC');
  const at = Date.parse(message.Timestamp);
  if (!Number.isFinite(at) || now.getTime() - at > SNS_MAX_AGE_MS || at - now.getTime() > SNS_MAX_SKEW_MS)
    throw new SnsMessageError('STALE');
  if (!certificateUrlAllowed(message.SigningCertURL)) throw new SnsMessageError('BAD_SIGNATURE');
  if (message.Type !== 'Notification' && !subscribeUrlAllowed(message.SubscribeURL!, message.TopicArn))
    throw new SnsMessageError('BAD_MESSAGE');
}

/** SignatureVersion 1 is SHA1withRSA and 2 is SHA256withRSA, over the string to sign, with the certificate's key. */
export function snsSignatureValid(message: SnsMessage, certificatePem: string) {
  try {
    const key = createPublicKey(certificatePem);
    return verify(
      message.SignatureVersion === '2' ? 'sha256' : 'sha1',
      Buffer.from(snsStringToSign(message), 'utf8'),
      key,
      Buffer.from(message.Signature, 'base64'),
    );
  } catch {
    return false;
  }
}

export type FeedbackKind = 'BOUNCE' | 'COMPLAINT' | 'DELIVERY' | 'OTHER';
export type SesFeedback = {
  kind: FeedbackKind;
  /** PERMANENT, TRANSIENT or UNDETERMINED with the sub-type, or the complaint's feedback type; at most 120 characters. */
  detail: string | null;
  /** The affected recipients, lower-cased, at most 50. */
  recipients: string[];
  /** Whether the recipients should no longer be emailed: a permanent bounce, or a complaint other than "not-spam". */
  suppress: boolean;
  /** The outbox event the email came from, read from the Message-ID Open Fieldwork set (`<outbox-<id>@<domain>>`). */
  outboxEventId: string | null;
  occurredAt: Date;
};
const ADDRESS = /^[^\s@<>,;]{1,200}@[^\s@<>,;]{1,200}$/;
/** "Name <a@b>" or "a@b", lower-cased; null when it is not one address. */
export function addressOf(value: unknown) {
  if (typeof value !== 'string') return null;
  const inner = value.trim().match(/<([^<>]+)>$/)?.[1] ?? value.trim();
  const address = inner.toLowerCase();
  return ADDRESS.test(address) && address.length <= 320 ? address : null;
}
const OUTBOX_MESSAGE_ID = /^<outbox-([A-Za-z0-9_-]{1,64})@[^<>\s]+>$/;
function outboxEventOf(mail: Record<string, unknown> | undefined) {
  const common = mail?.commonHeaders as Record<string, unknown> | undefined;
  const headers = Array.isArray(mail?.headers) ? (mail!.headers as { name?: unknown; value?: unknown }[]) : [];
  const candidates = [
    common?.messageId,
    ...headers
      .filter((header) => typeof header?.name === 'string' && header.name.toLowerCase() === 'message-id')
      .map((header) => header.value),
  ];
  for (const candidate of candidates) {
    const match = typeof candidate === 'string' ? candidate.trim().match(OUTBOX_MESSAGE_ID) : null;
    if (match) return match[1];
  }
  return null;
}
const words = (value: unknown) =>
  typeof value === 'string'
    ? value
        .trim()
        .replace(/[^A-Za-z0-9 _.:-]/g, '')
        .slice(0, 60)
    : '';

/**
 * An SES notification (the SNS Message): identity notifications carry `notificationType`, configuration-set event
 * publishing carries `eventType`. Anything else, such as sends, opens and clicks, is OTHER and changes nothing.
 */
export function readSesNotification(messageText: string, fallbackAt: Date): SesFeedback {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(messageText);
  } catch {
    throw new SnsMessageError('BAD_MESSAGE');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SnsMessageError('BAD_MESSAGE');
  const type = body.notificationType ?? body.eventType;
  const mail = body.mail && typeof body.mail === 'object' ? (body.mail as Record<string, unknown>) : undefined;
  const outboxEventId = outboxEventOf(mail);
  const when = (value: unknown) => {
    const at = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(at) ? new Date(at) : fallbackAt;
  };
  const list = (entries: unknown, key?: string) =>
    [
      ...new Set(
        (Array.isArray(entries) ? entries : [])
          .map((entry) => addressOf(key ? (entry as Record<string, unknown> | null)?.[key] : entry))
          .filter((address): address is string => !!address),
      ),
    ].slice(0, 50);
  if (type === 'Bounce') {
    const bounce = (body.bounce ?? {}) as Record<string, unknown>;
    const bounceType = words(bounce.bounceType).toUpperCase() || 'UNDETERMINED';
    const detail = `${bounceType}${words(bounce.bounceSubType) ? `/${words(bounce.bounceSubType)}` : ''}`.slice(0, 120);
    return {
      kind: 'BOUNCE',
      detail,
      recipients: list(bounce.bouncedRecipients, 'emailAddress'),
      suppress: bounceType === 'PERMANENT',
      outboxEventId,
      occurredAt: when(bounce.timestamp),
    };
  }
  if (type === 'Complaint') {
    const complaint = (body.complaint ?? {}) as Record<string, unknown>;
    const feedbackType = words(complaint.complaintFeedbackType).toLowerCase();
    const detail = (feedbackType || words(complaint.complaintSubType) || 'complaint').slice(0, 120);
    return {
      kind: 'COMPLAINT',
      detail,
      recipients: list(complaint.complainedRecipients, 'emailAddress'),
      suppress: feedbackType !== 'not-spam',
      outboxEventId,
      occurredAt: when(complaint.timestamp),
    };
  }
  if (type === 'Delivery') {
    const delivery = (body.delivery ?? {}) as Record<string, unknown>;
    return {
      kind: 'DELIVERY',
      detail: null,
      recipients: list(delivery.recipients),
      suppress: false,
      outboxEventId,
      occurredAt: when(delivery.timestamp),
    };
  }
  return {
    kind: 'OTHER',
    detail: words(type) || null,
    recipients: [],
    suppress: false,
    outboxEventId,
    occurredAt: when(mail?.timestamp),
  };
}
