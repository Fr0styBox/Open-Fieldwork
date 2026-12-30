import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { applyKeyPrefix, objectKey, storageConfig } from './storage-config';

// A shared bucket (docs/features/storage.md): shared-media under the open-fieldwork/ prefix, with the AWS default credential chain. Nothing
// here reaches a network: signing is local, and sent requests are captured before they would leave.
const local = {
  S3_ENDPOINT: 'http://127.0.0.1:59000',
  S3_PUBLIC_ENDPOINT: 'http://localhost:59000',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'open-fieldwork',
  S3_ACCESS_KEY: 'open-fieldwork',
  S3_SECRET_KEY: 'local-secret',
};
const sharedBucket = {
  S3_BUCKET: 'shared-media',
  S3_REGION: 'ap-south-1',
  S3_KEY_PREFIX: 'open-fieldwork/',
  S3_MANAGE_BUCKET: 'false',
  S3_ENDPOINT: '',
  S3_PUBLIC_ENDPOINT: '',
};

test('storage settings: the local store, AWS S3 with the instance role, nothing set, and every refused combination', () => {
  assert.deepEqual(storageConfig(local), {
    configured: true,
    endpoint: 'http://127.0.0.1:59000',
    publicEndpoint: 'http://localhost:59000',
    region: 'us-east-1',
    bucket: 'open-fieldwork',
    keyPrefix: '',
    credentials: { accessKeyId: 'open-fieldwork', secretAccessKey: 'local-secret' },
    forcePathStyle: true,
  });
  assert.deepEqual(
    storageConfig(sharedBucket),
    {
      configured: true,
      region: 'ap-south-1',
      bucket: 'shared-media',
      keyPrefix: 'open-fieldwork/',
      forcePathStyle: false,
    },
    'no endpoint, no keys: AWS S3 with the default credential chain',
  );
  assert.equal(storageConfig({}).configured, false);
  assert.equal(
    storageConfig({ ...local, S3_ENDPOINT: ' ' + local.S3_ENDPOINT + ' ' }).configured,
    true,
    'values are trimmed',
  );
  const refused: [Record<string, string>, RegExp][] = [
    [{ ...sharedBucket, S3_PUBLIC_ENDPOINT: 'https://files.example.invalid' }, /S3_PUBLIC_ENDPOINT needs S3_ENDPOINT/],
    [{ ...sharedBucket, S3_ACCESS_KEY: 'only-one' }, /both S3_ACCESS_KEY and S3_SECRET_KEY, or neither/],
    [{ ...local, S3_SECRET_KEY: '' }, /both S3_ACCESS_KEY and S3_SECRET_KEY/],
    [{ ...local, S3_ENDPOINT: 'ftp://store' }, /S3_ENDPOINT must be an http\(s\) address/],
    [{ ...local, S3_ENDPOINT: 'https://user:pass@store.example.invalid' }, /without credentials/],
    [{ ...sharedBucket, S3_KEY_PREFIX: 'open-fieldwork' }, /S3_KEY_PREFIX must be/],
    [{ ...sharedBucket, S3_KEY_PREFIX: '/open-fieldwork/' }, /S3_KEY_PREFIX must be/],
    [{ ...sharedBucket, S3_KEY_PREFIX: 'OPEN/' }, /S3_KEY_PREFIX must be/],
    [{ ...sharedBucket, S3_KEY_PREFIX: 'a/../' }, /S3_KEY_PREFIX must be/],
    [{ ...sharedBucket, S3_KEY_PREFIX: 'a//' }, /S3_KEY_PREFIX must be/],
    [{ ...sharedBucket, S3_MANAGE_BUCKET: '' }, /S3_MANAGE_BUCKET must be false with S3_KEY_PREFIX/],
    [{ ...sharedBucket, S3_MANAGE_BUCKET: 'true' }, /S3_MANAGE_BUCKET must be false/],
    [{ ...sharedBucket, S3_REGION: 'mumbai' }, /S3_REGION must be an AWS region/],
  ];
  for (const [env, message] of refused) assert.throws(() => storageConfig(env), message, JSON.stringify(env));
});

test('object keys: the prefix is added once, and nothing can leave it', () => {
  assert.equal(objectKey('open-fieldwork/', 'co1/jobs/abc'), 'open-fieldwork/co1/jobs/abc');
  assert.equal(
    objectKey('', 'co1/jobs/abc'),
    'co1/jobs/abc',
    'no prefix: the key is unchanged (local data keeps working)',
  );
  for (const bad of [
    '',
    '/co1/a',
    'co1/../other-app/a',
    '../a',
    'co1/./a',
    'co1//a',
    'co1\\a',
    'co1/a\u0000',
    'co1/\na',
    'x'.repeat(901),
    7,
    null,
  ])
    assert.throws(() => objectKey('open-fieldwork/', bad), /Invalid storage key/, String(bad));
  assert.throws(
    () => objectKey('open-fieldwork/', 'open-fieldwork/co1/a'),
    /already carries the prefix/,
    'never doubled',
  );
});

// A request captured just before it would be sent, with a fake empty answer.
function captureRequests(client: S3Client) {
  const requests: { method: string; hostname: string; path: string }[] = [];
  client.middlewareStack.add(
    (() => async (args: { request: { method: string; hostname: string; path: string } }) => {
      requests.push({ method: args.request.method, hostname: args.request.hostname, path: args.request.path });
      return { output: { $metadata: { httpStatusCode: 204 } }, response: {} };
    }) as never,
    { step: 'finalizeRequest', name: 'capture', priority: 'low' },
  );
  return requests;
}
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'synthetic-secret' };

test('the prefix middleware: commands and signed addresses, path-style (S3-compatible) and virtual-hosted (AWS S3)', async () => {
  const compatible = applyKeyPrefix(
    new S3Client({ endpoint: 'http://127.0.0.1:1', region: 'us-east-1', forcePathStyle: true, credentials }),
    'open-fieldwork/',
  );
  const requests = captureRequests(compatible);
  await compatible.send(new DeleteObjectCommand({ Bucket: 'shared-media', Key: 'co1/expenses/e1/sealed/s1' }));
  await compatible.send(new HeadBucketCommand({ Bucket: 'shared-media' }));
  assert.deepEqual(
    requests.map((row) => `${row.method} ${row.path}`),
    ['DELETE /shared-media/open-fieldwork/co1/expenses/e1/sealed/s1', 'HEAD /shared-media/'],
    'object commands get the prefix; bucket commands have no key',
  );
  await assert.rejects(
    compatible.send(new DeleteObjectCommand({ Bucket: 'shared-media', Key: '../other-app/secret' })),
    /Invalid storage key/,
  );
  assert.equal(requests.length, 2, 'a refused key never reaches the store');
  const put = new URL(
    await getSignedUrl(
      compatible,
      new PutObjectCommand({
        Bucket: 'shared-media',
        Key: 'co1/clients/c1/u1',
        ContentType: 'image/png',
        ContentLength: 10,
      }),
      { expiresIn: 300 },
    ),
  );
  assert.equal(put.pathname, '/shared-media/open-fieldwork/co1/clients/c1/u1');
  const aws = applyKeyPrefix(
    new S3Client({ region: 'ap-south-1', forcePathStyle: false, credentials }),
    'open-fieldwork/',
  );
  const get = new URL(
    await getSignedUrl(
      aws,
      new GetObjectCommand({
        Bucket: 'shared-media',
        Key: 'co1/notes/n1/u2',
        ResponseContentDisposition: 'attachment',
      }),
      { expiresIn: 60 },
    ),
  );
  assert.equal(
    get.hostname,
    'shared-media.s3.ap-south-1.amazonaws.com',
    'AWS S3: virtual-hosted address in the bucket region',
  );
  assert.equal(get.pathname, '/open-fieldwork/co1/notes/n1/u2');
  assert.match(get.searchParams.get('X-Amz-Credential') ?? '', /\/ap-south-1\/s3\/aws4_request$/);
  assert.equal(get.searchParams.get('X-Amz-Expires'), '60');
  const direct = applyKeyPrefix(new S3Client({ region: 'ap-south-1', forcePathStyle: false, credentials }), '');
  assert.equal(
    new URL(await getSignedUrl(direct, new GetObjectCommand({ Bucket: 'shared-media', Key: 'co1/a' }))).pathname,
    '/co1/a',
    'no prefix: unchanged',
  );
});
