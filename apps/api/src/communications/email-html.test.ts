import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brandedParts, emailHtml, emailLogoOk, linkedLine, LOGO_CID, MAX_EMAIL_LOGO_BYTES } from './email-html';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);

// Branding.
test('links are clickable without their trailing punctuation; everything else is escaped', () => {
  assert.equal(
    linkedLine('Open your client hub: http://localhost:3100/portal#token=abc_DEF-1.'),
    'Open your client hub: <a href="http://localhost:3100/portal#token=abc_DEF-1" style="color:#2d6148">http://localhost:3100/portal#token=abc_DEF-1</a>.',
  );
  assert.equal(
    linkedLine('<script>alert(\'x\')</script> & "quotes"'),
    '&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;quotes&quot;',
  );
  assert.equal(linkedLine('javascript:alert(1) is not a link'), 'javascript:alert(1) is not a link');
  assert.equal(
    linkedLine('(see https://example.invalid/a?b=1&c=2)'),
    '(see <a href="https://example.invalid/a?b=1&amp;c=2" style="color:#2d6148">https://example.invalid/a?b=1&amp;c=2</a>)',
  );
});

test('the HTML part keeps every line under the inline logo, with the company name as its text', () => {
  const html = emailHtml('Hi Rowan,\n\nYour quote is ready.', 'Larch & Sons <Gardens>');
  assert.match(html, new RegExp(`<img src="cid:${LOGO_CID}" alt="Larch &amp; Sons &lt;Gardens&gt;"`));
  assert.match(html, /Hi Rowan,<br>\n<br>\nYour quote is ready\./);
  assert.doesNotMatch(html, /<script|\son\w+=/i, 'no scripts or event handler attributes');
});

test('only real PNG or JPEG logos of at most 5 MB are used', () => {
  assert.equal(emailLogoOk({ content: png, contentType: 'image/png' }), true);
  assert.equal(emailLogoOk({ content: jpeg, contentType: 'image/jpeg' }), true);
  assert.equal(emailLogoOk({ content: png, contentType: 'image/jpeg' }), false, 'type and bytes must agree');
  assert.equal(emailLogoOk({ content: Buffer.from('GIF89a-----'), contentType: 'image/gif' }), false);
  assert.equal(emailLogoOk({ content: 'not bytes', contentType: 'image/png' }), false);
  assert.equal(
    emailLogoOk({
      content: Buffer.concat([png.subarray(0, 8), Buffer.alloc(MAX_EMAIL_LOGO_BYTES)]),
      contentType: 'image/png',
    }),
    false,
  );
});

test('a branded email adds the HTML part and the logo as an inline image', () => {
  const parts = brandedParts('Hello', {
    companyName: 'Larch Gardens',
    logo: { content: png, contentType: 'image/png' },
  });
  assert.deepEqual(
    { ...parts.inline, content: parts.inline.content.length },
    {
      filename: 'logo.png',
      content: png.length,
      contentType: 'image/png',
      cid: LOGO_CID,
      contentDisposition: 'inline',
    },
  );
  assert.match(parts.html, /Hello/);
  assert.equal(
    brandedParts('Hi', { companyName: 'X', logo: { content: jpeg, contentType: 'image/jpeg' } }).inline.filename,
    'logo.jpg',
  );
});
