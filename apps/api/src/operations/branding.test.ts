import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { brandingFields, headerColorOf, logoBox, logoUploadInput, maxLogoBytes, textOn } from './branding';

const branding = z.object(brandingFields).strict();

test('Brand colors are six-digit HEX, stored upper-case with a leading #', () => {
  assert.deepEqual(branding.parse({ brandColor: '2f6b4f', accentColor: '#f2b705', documentHeaderColor: null }), {
    brandColor: '#2F6B4F',
    accentColor: '#F2B705',
    documentHeaderColor: null,
  });
  for (const brandColor of ['#2F6B4', 'green', '#2F6B4FF', 'rgb(1,2,3)', ''])
    assert.equal(branding.safeParse({ brandColor }).success, false, brandColor);
  assert.equal(branding.safeParse({ logoSize: 'HUGE' }).success, false);
  assert.equal(branding.safeParse({ logoSize: 'LARGE', pdfShowCompanyPhone: false }).success, true);
});

test('the PDF header color is the document header color, else the brand color, else the default ink', () => {
  assert.equal(headerColorOf({ documentHeaderColor: '#123456', brandColor: '#2F6B4F' }), '#123456');
  assert.equal(headerColorOf({ documentHeaderColor: null, brandColor: '#2F6B4F' }), '#2F6B4F');
  assert.equal(headerColorOf({}), '#17372E');
});

test('header text keeps its contrast on light and dark header colors', () => {
  assert.equal(textOn('#17372E'), '#FFFFFF');
  assert.equal(textOn('#000000'), '#FFFFFF');
  assert.equal(textOn('#F2B705'), '#1A1A1A');
  assert.equal(textOn('#FFFFFF'), '#1A1A1A');
});

test('a logo is a PNG or JPG of at most 5 MB; sizes grow from small to large', () => {
  assert.equal(maxLogoBytes, 5 * 1024 * 1024);
  assert.equal(
    logoUploadInput.safeParse({ fileName: 'logo.png', contentType: 'image/png', size: maxLogoBytes }).success,
    true,
  );
  assert.equal(logoUploadInput.safeParse({ fileName: 'logo.jpg', contentType: 'image/jpeg', size: 1 }).success, true);
  for (const input of [
    { fileName: 'logo.gif', contentType: 'image/gif', size: 10 },
    { fileName: 'logo.png', contentType: 'image/png', size: maxLogoBytes + 1 },
    { fileName: 'a/b.png', contentType: 'image/png', size: 10 },
    { fileName: 'logo.png', contentType: 'image/png', size: 0 },
  ])
    assert.equal(logoUploadInput.safeParse(input).success, false, JSON.stringify(input));
  assert.ok(logoBox.SMALL.height < logoBox.MEDIUM.height && logoBox.MEDIUM.height < logoBox.LARGE.height);
});
