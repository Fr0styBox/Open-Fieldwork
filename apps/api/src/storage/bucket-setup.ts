import type { BucketLocationConstraint, CORSRule } from '@aws-sdk/client-s3';

/**
 * How the API prepares its bucket (docs/architecture/integrations.md). By default (`S3_MANAGE_BUCKET` unset or
 * `true`, the local setup) it creates a missing bucket and sets the browser-upload CORS rule on first use. With
 * `false` the operator owns the bucket and its CORS, so the API needs only object permissions and touches neither.
 * Any other value is a configuration error.
 */
export function managesBucket(value = process.env.S3_MANAGE_BUCKET) {
  const setting = value?.trim().toLowerCase();
  if (setting === undefined || setting === '' || setting === 'true') return true;
  if (setting === 'false') return false;
  throw Object.assign(new Error('S3_MANAGE_BUCKET must be true or false'), { name: 'StorageConfigurationError' });
}

/** A new bucket outside us-east-1 must name its region (AWS refuses it otherwise; S3-compatible stores accept it). */
export function createBucketInput(bucket: string, region = process.env.S3_REGION ?? 'us-east-1') {
  return region && region !== 'us-east-1'
    ? { Bucket: bucket, CreateBucketConfiguration: { LocationConstraint: region as BucketLocationConstraint } }
    : { Bucket: bucket };
}

/** The browser-upload rule the API sets when it manages the bucket: presigned PUTs from the web origins only. */
export function uploadCorsRules(webOrigin = process.env.WEB_ORIGIN ?? 'http://localhost:3100'): CORSRule[] {
  return [
    {
      AllowedOrigins: webOrigin.split(','),
      AllowedMethods: ['PUT'],
      AllowedHeaders: ['content-type', 'x-amz-*'],
      ExposeHeaders: ['ETag'],
      MaxAgeSeconds: 300,
    },
  ];
}
