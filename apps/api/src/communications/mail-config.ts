/**
 * How email leaves Open Fieldwork. `MAIL_MODE=local` (or `sandbox`) is the local Mailpit sandbox, unchanged.
 * `MAIL_MODE=smtp` is an SMTP relay from any provider that offers one (Postmark, Amazon SES, SendGrid and others).
 * `MAIL_MODE=ses` is the Amazon SES API with the AWS default credential chain (for example an instance role; no SMTP
 * credentials). Anything else is off: emails wait in the outbox. A setting that is missing or wrong turns sending off
 * with a reason that never repeats a secret.
 */
export type MailMode = 'DISABLED' | 'LOCAL_MAILPIT' | 'SMTP_RELAY' | 'SES_API';
/** An external email provider (the SMTP relay or the SES API): real delivery, the allowlist and the backlog hold apply. */
export const isProviderMode = (mode: MailMode) => mode === 'SMTP_RELAY' || mode === 'SES_API';
export type SmtpSecurity = 'starttls' | 'tls' | 'none';
export interface MailConfig {
  enabled: boolean;
  mode: MailMode;
  host: string;
  port: number;
  reason?: string;
  /** SMTP relay only. */
  secure?: SmtpSecurity;
  /** SES API only: the region of the verified SES identity. */
  region?: string;
  auth?: { user: string; pass: string } | null;
  from?: { name: string | null; address: string };
  /** Account-security email (password resets) from its own sender when MAIL_SYSTEM_FROM is set. */
  systemFrom?: { name: string | null; address: string } | null;
  /** Recipient domains a provider may send to; null sends to anyone (allowed only with NODE_ENV=production). */
  allowedDomains?: string[] | null;
  /** Emails queued before this moment are held in the outbox, so a backlog is reviewed before the first real send. */
  sendFrom?: Date;
}

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1', 'mailpit'];

export interface LocalMailConfig {
  enabled: boolean;
  host: string;
  port: number;
  reason?: string;
}
export function localMailConfig(env: NodeJS.ProcessEnv = process.env): LocalMailConfig {
  const host = env.SMTP_HOST ?? '127.0.0.1';
  const port = Number(env.SMTP_PORT ?? 51025);
  if (!['local', 'sandbox'].includes(env.MAIL_MODE ?? 'disabled'))
    return { enabled: false, host, port, reason: 'Local email sandbox is disabled. Set MAIL_MODE=local.' };
  if (!LOCAL_HOSTS.includes(host) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    return { enabled: false, host, port, reason: 'Only a configured local Mailpit sandbox is allowed.' };
  }
  return { enabled: true, host, port };
}

const ADDRESS =
  /^[^\s@<>,;"]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** `Name <address>` or a bare address; the name has no quotes, angle brackets or control characters. */
export function parseMailFrom(value: string | undefined) {
  const text = value?.trim() ?? '';
  const named = /^([^<>"\u0000-\u001f\u007f]{1,100}?)\s*<([^<>\s]+)>$/.exec(text);
  const name = named ? named[1].trim() : null,
    address = named ? named[2] : text;
  return ADDRESS.test(address) && address.length <= 254 ? { name: name || null, address } : null;
}

/** The domain part of an address, lower-cased. */
export const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** Whether every recipient is in the allowed domains (or no list applies). */
export const recipientsAllowed = (addresses: string[], allowed: string[] | null | undefined) =>
  !allowed || addresses.every((address) => allowed.includes(domainOf(address)));

type SenderSettings = Required<Pick<MailConfig, 'from' | 'systemFrom' | 'allowedDomains' | 'sendFrom'>>;
/** MAIL_FROM, MAIL_SYSTEM_FROM, the recipient allowlist and MAIL_SEND_FROM: the same rules for the relay and the SES API. */
function senderSettings(env: NodeJS.ProcessEnv): SenderSettings | string {
  const from = parseMailFrom(env.MAIL_FROM);
  if (!from) return 'Set MAIL_FROM to the verified sender, for example "Company <billing@example.com>".';
  const systemFrom = env.MAIL_SYSTEM_FROM?.trim() ? parseMailFrom(env.MAIL_SYSTEM_FROM) : null;
  if (env.MAIL_SYSTEM_FROM?.trim() && !systemFrom) return 'MAIL_SYSTEM_FROM must be a sender like MAIL_FROM, or empty.';
  const listed = (env.MAIL_ALLOWED_RECIPIENT_DOMAINS ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  if (listed.some((domain) => !DOMAIN.test(domain)))
    return 'MAIL_ALLOWED_RECIPIENT_DOMAINS must list domain names separated by commas.';
  // Outside production, test mail must never reach real people: an allowlist is required.
  if (!listed.length && env.NODE_ENV !== 'production')
    return 'Outside production, set MAIL_ALLOWED_RECIPIENT_DOMAINS so test mail reaches only those domains.';
  const sendFrom = new Date(env.MAIL_SEND_FROM ?? '');
  if (!env.MAIL_SEND_FROM || !/^\d{4}-\d{2}-\d{2}T/.test(env.MAIL_SEND_FROM) || Number.isNaN(sendFrom.getTime()))
    return 'Set MAIL_SEND_FROM (an ISO date and time); emails queued before it stay held for review.';
  return { from, systemFrom, allowedDomains: listed.length ? listed : null, sendFrom };
}

function smtpConfig(env: NodeJS.ProcessEnv): MailConfig {
  const host = (env.SMTP_HOST ?? '').trim();
  const port = Number(env.SMTP_PORT ?? 587);
  const off = (reason: string): MailConfig => ({ enabled: false, mode: 'SMTP_RELAY', host, port, reason });
  if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*|::1)$/.test(host))
    return off('Set SMTP_HOST to the relay host name.');
  if (!/^\d+$/.test(String(env.SMTP_PORT ?? 587)) || port < 1 || port > 65535)
    return off('SMTP_PORT must be a port number.');
  const secure = (env.SMTP_SECURE ?? 'starttls').trim().toLowerCase();
  if (!['starttls', 'tls', 'none'].includes(secure)) return off('SMTP_SECURE must be starttls, tls or none.');
  // An unencrypted connection is only for a relay on this machine or the local Mailpit (tests).
  if (secure === 'none' && !LOCAL_HOSTS.includes(host))
    return off('SMTP_SECURE=none is allowed only for a relay on this machine.');
  const user = env.SMTP_USER ?? '',
    pass = env.SMTP_PASSWORD ?? '';
  if (Boolean(user) !== Boolean(pass)) return off('Set both SMTP_USER and SMTP_PASSWORD, or neither.');
  const senders = senderSettings(env);
  if (typeof senders === 'string') return off(senders);
  return {
    enabled: true,
    mode: 'SMTP_RELAY',
    host,
    port,
    secure: secure as SmtpSecurity,
    auth: user ? { user, pass } : null,
    ...senders,
  };
}

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
/**
 * MAIL_MODE=ses: the Amazon SES API (SESv2 SendEmail with the raw message) in SES_REGION. Credentials come from the
 * AWS default chain (the EC2 instance role through IMDSv2), never from Open Fieldwork settings; no SMTP setting is
 * used.
 */
function sesConfig(env: NodeJS.ProcessEnv): MailConfig {
  const region = (env.SES_REGION ?? '').trim();
  const off = (reason: string): MailConfig => ({ enabled: false, mode: 'SES_API', host: '', port: 443, reason });
  if (!REGION.test(region))
    return off('Set SES_REGION to the region of the verified SES identity, for example ap-south-1.');
  const senders = senderSettings(env);
  if (typeof senders === 'string') return off(senders);
  return { enabled: true, mode: 'SES_API', host: `email.${region}.amazonaws.com`, port: 443, region, ...senders };
}

/**
 * How email leaves, for screens (the session's mailDelivery): the local test mailbox, an email provider, or not
 * set up (any mode without a usable configuration). SMTP_RELAY here means "sent through the email provider", for the
 * SMTP relay and the SES API alike: screens word both the same. Only the mode: no host, sender or credentials.
 */
export const mailDeliveryMode = (config: Pick<MailConfig, 'enabled' | 'mode'>) =>
  (!config.enabled ? 'DISABLED' : isProviderMode(config.mode) ? 'SMTP_RELAY' : 'LOCAL_MAILPIT') as
    'DISABLED' | 'SMTP_RELAY' | 'LOCAL_MAILPIT';

/** The mail settings in use: the SMTP relay for `MAIL_MODE=smtp`, the SES API for `ses`, otherwise the local sandbox rules. */
export function mailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const mode = (env.MAIL_MODE ?? '').trim().toLowerCase();
  if (mode === 'smtp') return smtpConfig(env);
  if (mode === 'ses') return sesConfig(env);
  const local = localMailConfig(env);
  return { ...local, mode: local.enabled ? 'LOCAL_MAILPIT' : 'DISABLED' };
}
