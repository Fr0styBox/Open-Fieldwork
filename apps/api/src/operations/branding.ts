import { z } from 'zod';

/**
 * Brand colors, the company logo and PDF header choices. Colors are stored as upper-case #RRGGBB. The header color
 * defaults to the main brand color, then to Open Fieldwork's ink.
 */
const hex = z
  .string()
  .trim()
  .regex(/^#?[0-9a-fA-F]{6}$/, 'Enter a color as a six-digit HEX code, such as #2F6B4F')
  .transform((value) => `#${value.replace(/^#/, '').toUpperCase()}`);
export const logoSizes = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export type LogoSize = (typeof logoSizes)[number];
/** Basic, Compact, or a #10 window envelope with one window (the client) or two (the company too). */
export const headerLayouts = ['BASIC', 'COMPACT', 'ENVELOPE_SINGLE', 'ENVELOPE_DUAL'] as const;
export type HeaderLayout = (typeof headerLayouts)[number];
export const headerStyles = ['CLEAN', 'MODERN'] as const;
export type HeaderStyle = (typeof headerStyles)[number];
export const footerSizes = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export type FooterSize = (typeof footerSizes)[number];
export const brandingFields = {
  brandColor: hex.nullable().optional(),
  accentColor: hex.nullable().optional(),
  documentHeaderColor: hex.nullable().optional(),
  logoSize: z.enum(logoSizes).optional(),
  pdfShowCompanyPhone: z.boolean().optional(),
  pdfShowCompanyEmail: z.boolean().optional(),
  pdfShowWebsite: z.boolean().optional(),
  pdfShowClientPhone: z.boolean().optional(),
  documentHeaderLayout: z.enum(headerLayouts).optional(),
  documentHeaderStyle: z.enum(headerStyles).optional(),
  documentFooterSize: z.enum(footerSizes).optional(),
  pdfShowClientCustomFields: z.boolean().optional(),
};
export const brandingSelect = {
  brandColor: true,
  accentColor: true,
  documentHeaderColor: true,
  logoSize: true,
  pdfShowCompanyPhone: true,
  pdfShowCompanyEmail: true,
  pdfShowWebsite: true,
  pdfShowClientPhone: true,
  documentHeaderLayout: true,
  documentHeaderStyle: true,
  documentFooterSize: true,
  pdfShowClientCustomFields: true,
} as const;

/** JPG or PNG, at most 5 MB. */
export const maxLogoBytes = 5 * 1024 * 1024;
export const logoUploadInput = z
  .object({
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((name) => !/[\x00-\x1f/\\]/.test(name), 'Use a plain file name'),
    contentType: z.enum(['image/png', 'image/jpeg'], { message: 'A logo is a PNG or JPG image' }),
    size: z.number().int().min(1).max(maxLogoBytes, 'A logo is at most 5 MB'),
  })
  .strict();

/** The largest box a logo fits on a PDF, in points, for each size. */
export const logoBox: Record<LogoSize, { width: number; height: number }> = {
  SMALL: { width: 110, height: 28 },
  MEDIUM: { width: 150, height: 40 },
  LARGE: { width: 190, height: 54 },
};

export const defaultHeaderColor = '#17372E';
/** The header color a PDF uses: the document header color, else the main brand color, else Open Fieldwork's ink. */
export const headerColorOf = (company: { documentHeaderColor?: string | null; brandColor?: string | null }) =>
  company.documentHeaderColor ?? company.brandColor ?? defaultHeaderColor;

/** Light or dark text on a header color, by relative luminance (WCAG formula). */
export function textOn(color: string) {
  const channel = (offset: number) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? '#1A1A1A' : '#FFFFFF';
}
