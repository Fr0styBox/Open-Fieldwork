import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { itemImageInput, maxItemImageBytes } from './item-images';
import { jobLineSchema, quoteDocumentLineSchema, quoteLineSchema } from '../common/validation';

test('An item image upload is a named PNG or JPEG of at most 10 MiB', () => {
  assert.equal(
    itemImageInput.safeParse({ fileName: 'planter.png', contentType: 'image/png', size: maxItemImageBytes }).success,
    true,
  );
  assert.equal(itemImageInput.safeParse({ fileName: 'planter.jpg', contentType: 'image/jpeg', size: 1 }).success, true);
  for (const input of [
    { fileName: 'planter.gif', contentType: 'image/gif', size: 10 },
    { fileName: 'planter.png', contentType: 'image/png', size: maxItemImageBytes + 1 },
    { fileName: 'planter.png', contentType: 'image/png', size: 0 },
    { fileName: ' ', contentType: 'image/png', size: 10 },
    { fileName: 'planter.png', contentType: 'image/png', size: 10, extra: true },
  ])
    assert.equal(itemImageInput.safeParse(input).success, false, JSON.stringify(input));
});

test('Quote and job lines may carry an image; quote template lines may not', () => {
  const line = { name: 'Planter', quantity: 1, unitPriceCents: 4500 };
  assert.equal(quoteDocumentLineSchema.safeParse({ ...line, imageId: 'img-1' }).success, true);
  assert.equal(quoteDocumentLineSchema.safeParse({ ...line, imageId: null }).success, true);
  assert.equal(
    quoteDocumentLineSchema.safeParse({ ...line, optional: false, selected: false, imageId: 'img-1' }).success,
    false,
    'the optional-item rule still applies',
  );
  assert.equal(jobLineSchema.safeParse({ ...line, imageId: 'img-1' }).success, true);
  assert.equal(quoteLineSchema.safeParse({ ...line, imageId: 'img-1' }).success, false, 'templates have no images');
  assert.equal(
    quoteLineSchema.safeParse({ ...line, unitPriceCents: -100, optional: true }).success,
    false,
    'a discount line still cannot be optional',
  );
});
