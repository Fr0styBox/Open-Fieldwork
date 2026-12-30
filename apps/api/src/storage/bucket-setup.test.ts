import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import { createBucketInput, managesBucket, uploadCorsRules } from './bucket-setup';
import { StorageService } from './storage.module';

// Operator-managed buckets for least-privilege storage credentials.
test('S3_MANAGE_BUCKET: unset or true manages the bucket, false leaves it to the operator, anything else is refused', () => {
  for (const value of [undefined, '', 'true', ' TRUE ']) assert.equal(managesBucket(value), true, String(value));
  assert.equal(managesBucket('false'), false);
  assert.throws(
    () => managesBucket('no'),
    (error: Error) =>
      error.name === 'StorageConfigurationError' && error.message === 'S3_MANAGE_BUCKET must be true or false',
  );
});

test('a bucket created outside us-east-1 names its region; the CORS rule allows presigned PUTs from the web origins', () => {
  assert.deepEqual(createBucketInput('files', 'us-east-1'), { Bucket: 'files' });
  assert.deepEqual(createBucketInput('files', 'ap-south-1'), {
    Bucket: 'files',
    CreateBucketConfiguration: { LocationConstraint: 'ap-south-1' },
  });
  assert.deepEqual(uploadCorsRules('https://app.example.invalid,https://admin.example.invalid')[0].AllowedOrigins, [
    'https://app.example.invalid',
    'https://admin.example.invalid',
  ]);
  assert.deepEqual(uploadCorsRules('https://app.example.invalid')[0].AllowedMethods, ['PUT']);
});

/** A StorageService whose S3 client is a fake that records the commands it is sent. */
function storage(bucketExists: boolean, manage: string | undefined, failWith?: number) {
  const saved = { ...process.env };
  Object.assign(process.env, {
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_ACCESS_KEY: 'test-access',
    S3_SECRET_KEY: 'test-secret-value',
    S3_REGION: 'eu-west-1',
    WEB_ORIGIN: 'https://app.example.invalid',
  });
  if (manage === undefined) delete process.env.S3_MANAGE_BUCKET;
  else process.env.S3_MANAGE_BUCKET = manage;
  const sent: { name: string; input: unknown }[] = [];
  const service = new StorageService();
  (service as unknown as { client: unknown }).client = {
    send: async (command: { constructor: { name: string }; input: unknown }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      if (failWith && command.constructor.name === 'HeadBucketCommand')
        throw Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: failWith } });
      if (!bucketExists && command.constructor.name === 'HeadBucketCommand')
        throw Object.assign(new Error('missing'), { $metadata: { httpStatusCode: 404 } });
      return {};
    },
  };
  const restore = () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  };
  return { service, sent, restore };
}

test('by default a missing bucket is created in its region and given the upload CORS rule, once', async () => {
  const { service, sent, restore } = storage(false, undefined);
  try {
    await service.ready();
    await service.ready();
    assert.deepEqual(
      sent.map((call) => call.name),
      ['HeadBucketCommand', 'CreateBucketCommand', 'PutBucketCorsCommand'],
    );
    assert.deepEqual(sent[1].input, {
      Bucket: 'open-fieldwork',
      CreateBucketConfiguration: { LocationConstraint: 'eu-west-1' },
    });
  } finally {
    restore();
  }
});

test('with S3_MANAGE_BUCKET=false the API sends no bucket commands; a bad value or a refused bucket is unavailable', async () => {
  const managed = storage(true, 'false');
  try {
    await managed.service.ready();
    assert.deepEqual(managed.sent, []);
  } finally {
    managed.restore();
  }
  const wrong = storage(true, 'maybe');
  try {
    await assert.rejects(wrong.service.ready(), ServiceUnavailableException);
  } finally {
    wrong.restore();
  }
  const refused = storage(true, 'true', 403);
  try {
    await assert.rejects(refused.service.ready(), ServiceUnavailableException);
    assert.deepEqual(
      refused.sent.map((call) => call.name),
      ['HeadBucketCommand'],
    );
  } finally {
    refused.restore();
  }
});
