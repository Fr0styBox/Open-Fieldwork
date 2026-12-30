// Brand colors, logo checks and PDF header choices. Pure helpers.
export const maxLogoBytes = 5 * 1024 * 1024;
export const logoSizeOptions = [
  { value: 'SMALL', label: 'Small' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'LARGE', label: 'Large' },
] as const;
export const headerChoices = [
  { key: 'pdfShowCompanyPhone', label: 'Company phone', on: true },
  { key: 'pdfShowCompanyEmail', label: 'Company email', on: true },
  { key: 'pdfShowWebsite', label: 'Website', on: true },
  { key: 'pdfShowClientPhone', label: 'Client phone', on: true },
  { key: 'pdfShowClientCustomFields', label: 'Client custom fields', on: false },
] as const;
/** Where the header puts the company and client (the envelope layouts line the address up with a #10 window). */
export const headerLayoutOptions = [
  { value: 'BASIC', label: 'Basic' },
  { value: 'COMPACT', label: 'Compact' },
  { value: 'ENVELOPE_SINGLE', label: '#10 envelope, single window' },
  { value: 'ENVELOPE_DUAL', label: '#10 envelope, dual window' },
] as const;
export const headerStyleOptions = [
  { value: 'CLEAN', label: 'Clean' },
  { value: 'MODERN', label: 'Modern' },
] as const;
export const footerSizeOptions = [
  { value: 'SMALL', label: 'Small' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'LARGE', label: 'Large' },
] as const;
/** Whether a header choice is on: as stored, or its default when the company has none yet. */
export const headerChoiceOn = (choice: { key: string; on: boolean }, company: Record<string, unknown>) =>
  typeof company[choice.key] === 'boolean' ? company[choice.key] === true : choice.on;

/** "#2f6b4f", "2F6B4F" → "#2F6B4F"; empty → null (no color). Anything else is an error the form shows. */
export function normalizeHex(value: string, label: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^#?[0-9a-fA-F]{6}$/.test(trimmed)) throw new Error(`${label} must be a six-digit HEX code, such as #2F6B4F.`);
  return `#${trimmed.replace(/^#/, '').toUpperCase()}`;
}

/** What is wrong with a chosen logo file before uploading it, or null (JPG or PNG, at most 5 MB). */
export function logoProblem(file: { type: string; size: number }) {
  if (!['image/png', 'image/jpeg'].includes(file.type)) return 'Choose a PNG or JPG image.';
  if (file.size > maxLogoBytes) return 'A logo can be at most 5 MB.';
  if (!file.size) return 'This file is empty.';
  return null;
}

/** The PATCH body for the branding form. */
export function brandingPayload(form: {
  brandColor: string;
  accentColor: string;
  documentHeaderColor: string;
  logoSize: string;
  headerLayout?: string;
  headerStyle?: string;
  footerSize?: string;
  checked: Record<string, boolean>;
}) {
  return {
    brandColor: normalizeHex(form.brandColor, 'The main brand color'),
    accentColor: normalizeHex(form.accentColor, 'The accent color'),
    documentHeaderColor: normalizeHex(form.documentHeaderColor, 'The PDF header color'),
    logoSize: form.logoSize,
    ...(form.headerLayout ? { documentHeaderLayout: form.headerLayout } : {}),
    ...(form.headerStyle ? { documentHeaderStyle: form.headerStyle } : {}),
    ...(form.footerSize ? { documentFooterSize: form.footerSize } : {}),
    ...Object.fromEntries(
      headerChoices.map((choice) => [
        choice.key,
        choice.on ? form.checked[choice.key] !== false : form.checked[choice.key] === true,
      ]),
    ),
  };
}

/** The Branding form's values as the settings request takes them; a bad color throws. */
export function brandingFormPayload(data: FormData) {
  const text = (name: string) => String(data.get(name) ?? '');
  return brandingPayload({
    brandColor: text('brandColor'),
    accentColor: text('accentColor'),
    documentHeaderColor: text('documentHeaderColor'),
    logoSize: text('logoSize'),
    headerLayout: text('documentHeaderLayout'),
    headerStyle: text('documentHeaderStyle'),
    footerSize: text('documentFooterSize'),
    checked: Object.fromEntries(headerChoices.map((choice) => [choice.key, data.get(choice.key) === 'on'])),
  });
}

/**
 * Text that reads on a brand color — white, or the app's dark green when white would be hard to read (WCAG
 * relative luminance; the darker choice wins below a contrast of 4.5 for white).
 */
export function readableOn(hex: string) {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!value) return '#ffffff';
  const channel = (index: number) => {
    const c = parseInt(value.slice(index, index + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return 1.05 / (luminance + 0.05) >= 4.5 ? '#ffffff' : '#1f2a1f';
}
