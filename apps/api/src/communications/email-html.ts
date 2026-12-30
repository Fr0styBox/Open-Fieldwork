/**
 * Branding: an email from a company with a logo gets an HTML alternative with the logo at the top. The text part
 * stays the message of record (sent copies keep it); the HTML part is the same text, escaped, with links made
 * clickable. Brand colors are not applied to emails, so only the logo is used. Companies without a logo send text
 * only, as before.
 */
export type EmailLogo = { content: Buffer; contentType: 'image/png' | 'image/jpeg' };
export type EmailBranding = { companyName: string; logo: EmailLogo };

/** The inline logo's Content-ID, referenced from the HTML part. */
export const LOGO_CID = 'company-logo@open-fieldwork.invalid';
export const MAX_EMAIL_LOGO_BYTES = 5 * 1024 * 1024;

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** One line of text: web links become links (without trailing punctuation); everything else is escaped. */
export function linkedLine(line: string) {
  return line
    .split(/(https?:\/\/[^\s<>"]+)/)
    .map((part, index) => {
      if (index % 2 === 0) return escapeHtml(part);
      const trailing = part.match(/[.,;:!?)\]]+$/)?.[0] ?? '';
      const url = trailing ? part.slice(0, -trailing.length) : part;
      return `<a href="${escapeHtml(url)}" style="color:#2d6148">${escapeHtml(url)}</a>${escapeHtml(trailing)}`;
    })
    .join('');
}

/** A real PNG or JPEG of at most 5 MB: the only logos an email carries. */
export function emailLogoOk(logo: { content: unknown; contentType: unknown }): logo is EmailLogo {
  if (!Buffer.isBuffer(logo.content) || logo.content.length < 8 || logo.content.length > MAX_EMAIL_LOGO_BYTES)
    return false;
  if (logo.contentType === 'image/png')
    return logo.content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (logo.contentType === 'image/jpeg')
    return logo.content[0] === 0xff && logo.content[1] === 0xd8 && logo.content[2] === 0xff;
  return false;
}

/** The HTML alternative: the logo, then the text line by line. */
export function emailHtml(text: string, companyName: string) {
  const body = text.split('\n').map(linkedLine).join('<br>\n');
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>',
    '<body style="margin:0;padding:24px 12px;background:#f4f6f1;font-family:Arial,Helvetica,sans-serif;color:#1f2a1c">',
    '<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e3e8dc;border-radius:8px;padding:24px">',
    `<img src="cid:${LOGO_CID}" alt="${escapeHtml(companyName)}" style="display:block;max-width:240px;max-height:72px;margin:0 0 20px">`,
    `<div style="font-size:14px;line-height:1.6">${body}</div>`,
    '</div></body></html>',
  ].join('\n');
}

/** The HTML part and the inline logo attachment for a branded email. */
export function brandedParts(text: string, branding: EmailBranding) {
  const extension = branding.logo.contentType === 'image/png' ? 'png' : 'jpg';
  return {
    html: emailHtml(text, branding.companyName),
    inline: {
      filename: `logo.${extension}`,
      content: branding.logo.content,
      contentType: branding.logo.contentType,
      cid: LOGO_CID,
      contentDisposition: 'inline' as const,
    },
  };
}
