import { z } from 'zod';
import {
  brandingFields,
  headerColorOf,
  type FooterSize,
  type HeaderLayout,
  type HeaderStyle,
  type LogoSize,
} from '../operations/branding';
import { documentSettingsFields, type DocumentSettings } from '../operations/document-settings';
import type { DocumentBrand, DocumentKind, PublicDocument } from './document-model';

/**
 * A sample quote, invoice or job PDF drawn with the company's saved details and the settings being edited, before
 * they are saved. The sample client, lines and amounts are fixed placeholders (fixed sample content), so nothing
 * about real clients appears and nothing is stored.
 */
export const documentPreviewInput = z
  .object({
    kind: z.enum(['QUOTE', 'INVOICE', 'JOB']),
    branding: z.object(brandingFields).strict().optional(),
    documents: z.object(documentSettingsFields).strict().optional(),
  })
  .strict();
export type DocumentPreviewInput = z.infer<typeof documentPreviewInput>;
type Branding = NonNullable<DocumentPreviewInput['branding']>;
type SavedBranding = { brandColor: string | null; documentHeaderColor: string | null };

/** The saved brand with the unsaved choices laid over it (only what the request names changes). */
export function previewBrand(
  saved: DocumentBrand,
  savedColors: SavedBranding,
  branding: Branding = {},
  documents: Partial<DocumentSettings> = {},
): DocumentBrand {
  const pick = <T>(value: T | undefined, fallback: T) => (value === undefined ? fallback : value);
  return {
    ...saved,
    headerColor:
      branding.brandColor !== undefined || branding.documentHeaderColor !== undefined
        ? headerColorOf({
            brandColor: pick(branding.brandColor, savedColors.brandColor),
            documentHeaderColor: pick(branding.documentHeaderColor, savedColors.documentHeaderColor),
          })
        : saved.headerColor,
    logoSize: pick(branding.logoSize as LogoSize | undefined, saved.logoSize),
    showCompanyPhone: pick(branding.pdfShowCompanyPhone, saved.showCompanyPhone),
    showCompanyEmail: pick(branding.pdfShowCompanyEmail, saved.showCompanyEmail),
    showWebsite: pick(branding.pdfShowWebsite, saved.showWebsite),
    showClientPhone: pick(branding.pdfShowClientPhone, saved.showClientPhone),
    headerLayout: pick(branding.documentHeaderLayout as HeaderLayout | undefined, saved.headerLayout),
    headerStyle: pick(branding.documentHeaderStyle as HeaderStyle | undefined, saved.headerStyle),
    footerSize: pick(branding.documentFooterSize as FooterSize | undefined, saved.footerSize),
    showClientCustomFields: pick(branding.pdfShowClientCustomFields, saved.showClientCustomFields),
    quoteAsEstimate: pick(documents.quoteAsEstimate, saved.quoteAsEstimate),
    quoteDepositText: pick(documents.quoteDepositText, saved.quoteDepositText),
    jobSignatureLine: pick(documents.jobShowSignatureLine, saved.jobSignatureLine),
    invoicePaidDate: pick(documents.invoiceShowPaidDate, saved.invoicePaidDate),
    paymentStub: pick(documents.invoicePaymentStub, saved.paymentStub),
  };
}

const DAY = 86_400_000;
/** The sample: three lines (one not taxable), the company's default tax, and for invoices a part payment and a past due date. */
export function previewDocument(
  kind: DocumentKind,
  company: PublicDocument['company'],
  tax: { taxBps: number; taxComponents: PublicDocument['taxComponents'] },
  settings: DocumentSettings,
  disclaimer: string | null,
  now: Date,
): PublicDocument {
  const { taxBps } = tax;
  const lineItems = [
    { name: 'Lawn care visit', quantity: '2', unitPriceCents: 4500, taxable: true, totalCents: 9000 },
    { name: 'Hedge trimming', quantity: '1', unitPriceCents: 12000, taxable: true, totalCents: 12000 },
    { name: 'Green waste removal', quantity: '1', unitPriceCents: 3500, taxable: false, totalCents: 3500 },
  ];
  const subtotalCents = lineItems.reduce((sum, line) => sum + line.totalCents, 0);
  const taxCents = Math.round(
    (lineItems.filter((line) => line.taxable).reduce((sum, line) => sum + line.totalCents, 0) * taxBps) / 10_000,
  );
  const totalCents = subtotalCents + taxCents;
  const base = {
    kind,
    number: 0,
    status: 'SAMPLE_PREVIEW',
    generatedAt: now,
    company,
    client: {
      name: 'Sample Client',
      email: 'client@example.invalid',
      phone: '555-0100',
      billingAddress: '12 Sample Street\nSpringfield 00000',
    },
    property: { name: 'Main property', address: '12 Sample Street', city: 'Springfield', postalCode: '00000' },
    lineItems,
    subtotalCents,
    discountCents: 0,
    taxBps,
    taxComponents: tax.taxComponents ?? null,
    taxCents,
    totalCents,
    customFields: [],
  };
  if (kind === 'quote') {
    return {
      ...base,
      createdAt: now,
      dueAt: new Date(now.getTime() + 30 * DAY),
      issuedAt: now,
      // A required deposit, so the deposit language shows.
      depositCents: Math.round(totalCents / 5),
      clientMessage: 'Thank you for the opportunity to quote this work.',
      disclaimer,
      clientView: {
        showQuantities: settings.quoteShowQuantities,
        showUnitPrices: settings.quoteShowUnitPrices,
        showLineTotals: settings.quoteShowLineTotals,
        showTotals: settings.quoteShowTotals,
        showSignatureLine: settings.quoteShowSignatureLine,
      },
    };
  }
  if (kind === 'job') return { ...base, createdAt: now, dueAt: null };
  // An issued invoice past its due date with a part payment, so the late stamp, balance and payment stub can show.
  const paidCents = 5000;
  return {
    ...base,
    createdAt: new Date(now.getTime() - 45 * DAY),
    issuedAt: new Date(now.getTime() - 45 * DAY),
    dueAt: new Date(now.getTime() - 15 * DAY),
    paidCents,
    depositCents: 0,
    payments: [{ amountCents: paidCents, method: 'CHEQUE', createdAt: new Date(now.getTime() - 20 * DAY) }],
    overdue: true,
    paidAt: null,
    accountBalanceCents: settings.invoiceShowAccountBalance ? totalCents - paidCents + 15000 : null,
    clientView: {
      showQuantities: settings.invoiceShowQuantities,
      showUnitPrices: settings.invoiceShowUnitPrices,
      showLineTotals: settings.invoiceShowLineTotals,
      showTotals: true,
      showLateStamp: settings.invoiceShowLateStamp,
      showAccountBalance: settings.invoiceShowAccountBalance,
    },
  };
}

/** Saved document settings with the unsaved ones laid over them (only the document settings, nothing else of the row). */
export function previewSettings(saved: DocumentSettings, documents: Partial<DocumentSettings> = {}): DocumentSettings {
  const read = (source: object, key: string) => (source as Record<string, unknown>)[key];
  return Object.fromEntries(
    Object.keys(documentSettingsFields).map((key) => [
      key,
      read(documents, key) === undefined ? read(saved, key) : read(documents, key),
    ]),
  ) as DocumentSettings;
}
