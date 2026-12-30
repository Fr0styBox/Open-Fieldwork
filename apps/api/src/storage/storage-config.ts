import type { S3Client } from '@aws-sdk/client-s3';
import { managesBucket } from './bucket-setup';

/**
 * Where files are stored (docs/features/storage.md). Two layouts:
 * - An S3-compatible store (local SeaweedFS): S3_ENDPOINT (and S3_PUBLIC_ENDPOINT for browsers),
 *   path-style addresses, usually static keys.
 * - AWS S3 itself: no endpoint, the bucket's region in S3_REGION, virtual-hosted addresses, and no keys: the
 *   AWS default credential chain (the EC2 instance role through IMDSv2, refreshed by the SDK).
 * S3_KEY_PREFIX (for example "open-fieldwork/") places every object under one prefix of a shared bucket. Database rows keep
 * the logical key (without the prefix); the prefix is added only at the S3 client, for every command and signed address.
 */
export type StorageConfig = {
  configured: true;
  endpoint?: string;
  publicEndpoint?: string;
  region: string;
  bucket: string;
  keyPrefix: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  forcePathStyle: boolean;
};
export type StorageNotConfigured = { configured: false; reason: string };

export const configurationError = (message: string) =>
  Object.assign(new Error(message), { name: 'StorageConfigurationError' });
// Lower-case path segments, each ending in "/": "open-fieldwork/" or "apps/open-fieldwork/".
export const KEY_PREFIX = /^(?:[a-z0-9][a-z0-9._-]{0,62}\/){1,4}$/;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

/** Reads and checks the storage settings. A wrong combination throws (and stops start-up); nothing set is "not configured". */
export function storageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig | StorageNotConfigured {
  const value = (key: string) => (env[key] ?? '').trim();
  const endpoint = value('S3_ENDPOINT') || undefined,
    publicEndpoint = value('S3_PUBLIC_ENDPOINT') || undefined;
  const accessKeyId = value('S3_ACCESS_KEY'),
    secretAccessKey = value('S3_SECRET_KEY');
  if (publicEndpoint && !endpoint)
    throw configurationError('S3_PUBLIC_ENDPOINT needs S3_ENDPOINT (leave both empty for AWS S3)');
  for (const [key, url] of [
    ['S3_ENDPOINT', endpoint],
    ['S3_PUBLIC_ENDPOINT', publicEndpoint],
  ] as const) {
    if (!url) continue;
    let parsed: URL | undefined;
    try {
      parsed = new URL(url);
    } catch {
      /* checked below */
    }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw configurationError(`${key} must be an http(s) address without credentials`);
  }
  if (!!accessKeyId !== !!secretAccessKey)
    throw configurationError(
      'Set both S3_ACCESS_KEY and S3_SECRET_KEY, or neither (the AWS default credential chain, such as an instance role)',
    );
  const keyPrefix = value('S3_KEY_PREFIX');
  if (keyPrefix && !KEY_PREFIX.test(keyPrefix))
    throw configurationError(
      'S3_KEY_PREFIX must be lower-case path segments each ending in "/", for example open-fieldwork/',
    );
  // A prefix means a shared bucket: Open Fieldwork must never create it or replace its CORS rules.
  if (keyPrefix && managesBucket(env.S3_MANAGE_BUCKET))
    throw configurationError(
      "S3_MANAGE_BUCKET must be false with S3_KEY_PREFIX: a shared bucket's settings belong to its owner",
    );
  const region = value('S3_REGION') || (endpoint ? 'us-east-1' : '');
  if (!endpoint && !region)
    return { configured: false, reason: 'Set S3_ENDPOINT (an S3-compatible store) or S3_REGION (AWS S3)' };
  if (!endpoint && !REGION.test(region))
    throw configurationError("S3_REGION must be an AWS region such as ap-south-1 (the bucket's own region)");
  return {
    configured: true,
    ...(endpoint ? { endpoint } : {}),
    ...(publicEndpoint ? { publicEndpoint } : {}),
    region,
    bucket: value('S3_BUCKET') || 'open-fieldwork',
    keyPrefix,
    ...(accessKeyId ? { credentials: { accessKeyId, secretAccessKey } } : {}),
    // S3-compatible stores need path-style addresses; AWS S3 uses virtual-hosted ones.
    forcePathStyle: !!endpoint,
  };
}

/**
 * A logical storage key (as kept in the database) → the S3 object key: the prefix plus the key. Refuses anything that
 * could escape the prefix or address another object: empty or absolute keys, "." or ".." segments, empty segments,
 * backslashes, control characters, and a key that already carries the prefix (no double prefixing).
 */
export function objectKey(prefix: string, key: unknown) {
  if (
    typeof key !== 'string' ||
    !key ||
    key.length > 900 ||
    key.startsWith('/') ||
    key.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(key) ||
    key.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  )
    throw configurationError('Invalid storage key');
  if (prefix && key.startsWith(prefix)) throw configurationError('Storage key already carries the prefix');
  return prefix + key;
}

/** Adds the prefix to the Key of every command this client sends or signs (getSignedUrl runs the client's middleware). */
export function applyKeyPrefix(client: S3Client, prefix: string) {
  client.middlewareStack.add(
    (next) => async (args) => {
      const input = args.input as { Key?: unknown } | undefined;
      if (input && 'Key' in input)
        return next({ ...args, input: { ...input, Key: objectKey(prefix, input.Key) } as typeof args.input });
      return next(args);
    },
    { step: 'initialize', name: 'openFieldworkObjectKeyPrefix', priority: 'high' },
  );
  return client;
}
