import { z } from 'zod';

/**
 * company-configurable, versioned legal documents. The rules that need no database: the three documents, their public
 * addresses, input shapes, the checks before publishing and which published version is in effect on a company-local
 * day.
 */
export const LEGAL_KINDS = ['PRIVACY_POLICY', 'CLIENT_HUB_TERMS', 'DATA_RETENTION_POLICY'] as const;
export type LegalKind = (typeof LEGAL_KINDS)[number];
export const LEGAL_TITLES: Record<LegalKind, string> = {
  PRIVACY_POLICY: 'Privacy Policy',
  CLIENT_HUB_TERMS: 'Client Hub Terms',
  DATA_RETENTION_POLICY: 'Data Retention and Deletion Policy',
};
/** The public page of each document is /legal/<client hub key>/<slug>. */
export const LEGAL_SLUGS: Record<LegalKind, string> = {
  PRIVACY_POLICY: 'privacy-policy',
  CLIENT_HUB_TERMS: 'client-hub-terms',
  DATA_RETENTION_POLICY: 'data-retention-policy',
};
export const kindOfSlug = (slug: string): LegalKind | null =>
  LEGAL_KINDS.find((kind) => LEGAL_SLUGS[kind] === slug) ?? null;
export const START_FROM = ['STARTER', 'BLANK', 'PREVIOUS'] as const;
export const MAX_BODY = 60_000;

/** A real calendar day written YYYY-MM-DD (company-local). */
export const localDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-01')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'Use a real date');

export const createInput = z.object({ kind: z.enum(LEGAL_KINDS), startFrom: z.enum(START_FROM) }).strict();
/** Saving a draft names the revision it was edited from, so two editors never overwrite each other unseen. */
export const draftInput = z
  .object({
    revision: z.number().int().min(1),
    title: z.string().trim().min(1, 'Give the document a title').max(200).optional(),
    body: z
      .string()
      .max(MAX_BODY, `Keep the text to ${MAX_BODY.toLocaleString('en')} characters`)
      .optional(),
    effectiveDate: localDay.nullable().optional(),
    requiresAcknowledgment: z.boolean().optional(),
    changeSummary: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .transform((value) => (value ? value : value === undefined ? undefined : null)),
  })
  .strict();
export const publishInput = z.object({ revision: z.number().int().min(1), effectiveDate: localDay }).strict();
export const acknowledgeInput = z.object({ versionId: z.string().min(1).max(64) }).strict();
export const publicVersionQuery = z.object({ version: z.coerce.number().int().min(1).max(100000).optional() }).strict();

/** Starter placeholders look like [[Legal name of your business]]; each must be completed before publishing. */
export function placeholdersIn(...texts: string[]) {
  const found = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/\[\[([^\]\n]{0,600})\]\]/g)) found.add(`[[${match[1]}]]`);
    // An unclosed "[[" is still unfinished text (the database refuses any "[[" in a published version).
    if (text.replace(/\[\[([^\]\n]{0,600})\]\]/g, '').includes('[[')) found.add('[[');
  }
  return [...found];
}

export type PublishProblem = 'PLACEHOLDERS_LEFT' | 'EMPTY_TEXT' | 'EFFECTIVE_DATE_PAST' | 'EFFECTIVE_BEFORE_PREVIOUS';
/**
 * Why a draft cannot be published yet. A version takes effect on its company-local date, never earlier than today (so
 * a published document is never backdated) and never before the version published before it.
 */
export function publishProblems(
  draft: { title: string; body: string },
  effectiveDate: string,
  today: string,
  latestEffective: string | null,
): PublishProblem[] {
  const problems: PublishProblem[] = [];
  if (placeholdersIn(draft.title, draft.body).length) problems.push('PLACEHOLDERS_LEFT');
  if (!draft.body.trim()) problems.push('EMPTY_TEXT');
  if (effectiveDate < today) problems.push('EFFECTIVE_DATE_PAST');
  if (latestEffective && effectiveDate < latestEffective) problems.push('EFFECTIVE_BEFORE_PREVIOUS');
  return problems;
}
export const PUBLISH_MESSAGES: Record<PublishProblem, string> = {
  PLACEHOLDERS_LEFT:
    'Complete or remove every placeholder in double square brackets, such as [[Legal name of your business]], before publishing',
  EMPTY_TEXT: 'Write the document before publishing it',
  EFFECTIVE_DATE_PAST: 'Choose today or a later date: a published version cannot take effect in the past',
  EFFECTIVE_BEFORE_PREVIOUS: 'Choose a date on or after the date the previous version takes effect',
};

type Published = { version: number; effectiveDate: string | null };
/**
 * The version in effect on `today` (the latest effective date on or before it; the higher version on the same day)
 * and the next one scheduled after it, if any.
 */
export function inEffect<T extends Published>(published: T[], today: string) {
  const dated = published.filter((row): row is T & { effectiveDate: string } => !!row.effectiveDate);
  const order = (a: T & { effectiveDate: string }, b: T & { effectiveDate: string }) =>
    a.effectiveDate.localeCompare(b.effectiveDate) || a.version - b.version;
  const effective = dated.filter((row) => row.effectiveDate <= today).sort(order);
  const scheduled = dated.filter((row) => row.effectiveDate > today).sort(order);
  return {
    current: effective.at(-1) ?? null,
    earlier: effective.slice(0, -1).reverse(),
    upcoming: scheduled[0] ?? null,
    scheduled,
  };
}
