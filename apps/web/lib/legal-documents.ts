/**
 * Versioned legal documents (Privacy Policy, Client Hub Terms, Data Retention and Deletion Policy). The API decides
 * what may be done; these helpers word it and turn the plain text into blocks.
 */
export type LegalKind = 'PRIVACY_POLICY' | 'CLIENT_HUB_TERMS' | 'DATA_RETENTION_POLICY';
export type LegalLink = { kind: LegalKind; title: string; version: number; effectiveDate: string | null; url: string };
export type TermsToAccept = {
  versionId: string;
  version: number;
  title: string;
  body: string;
  effectiveDate: string | null;
  url: string;
};
export type HubLegal = { documents: LegalLink[]; termsToAccept: TermsToAccept | null };
type Person = { id: string; name: string } | null;
export type LegalVersion = {
  id: string;
  kind: LegalKind;
  version: number;
  status: 'DRAFT' | 'PUBLISHED';
  title: string;
  effectiveDate: string | null;
  requiresAcknowledgment: boolean;
  changeSummary: string | null;
  startedFrom: 'STARTER' | 'BLANK' | 'PREVIOUS';
  revision: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  createdBy: Person;
  updatedBy: Person;
  publishedBy: Person;
  acknowledgments: number;
};
export type LegalDocumentSummary = {
  kind: LegalKind;
  title: string;
  publicUrl: string;
  current: LegalVersion | null;
  upcoming: LegalVersion | null;
  draft: LegalVersion | null;
  history: LegalVersion[];
  capabilities: { canStart: boolean; canCopyPrevious: boolean; canAskForAcceptance: boolean };
};
export type LegalOverview = { today: string; timeZone: string; documents: LegalDocumentSummary[] };
export type PublishProblem = 'PLACEHOLDERS_LEFT' | 'EMPTY_TEXT' | 'EFFECTIVE_DATE_PAST' | 'EFFECTIVE_BEFORE_PREVIOUS';
export type LegalVersionDetail = LegalVersion & {
  body: string;
  publicUrl: string;
  today: string;
  placeholders: string[];
  publishProblems?: PublishProblem[];
  earliestEffectiveDate?: string;
};
export type PublicLegalDocument = {
  companyName: string;
  kind: LegalKind;
  slug: string;
  title: string;
  body: string;
  version: number;
  effectiveDate: string;
  changeSummary: string | null;
  isCurrent: boolean;
  versions: { version: number; effectiveDate: string; current: boolean }[];
  upcoming: { version: number; effectiveDate: string } | null;
  documents: { kind: LegalKind; slug: string; title: string }[];
};

export const startLabels: Record<'STARTER' | 'BLANK' | 'PREVIOUS', string> = {
  STARTER: 'Open Fieldwork starter draft',
  BLANK: 'Blank page',
  PREVIOUS: 'Copy of the latest published version',
};
export const problemText: Record<PublishProblem, string> = {
  PLACEHOLDERS_LEFT: 'Complete or remove every placeholder in double square brackets, including the review note.',
  EMPTY_TEXT: 'Write the document before publishing it.',
  EFFECTIVE_DATE_PAST: 'Choose today or a later date. A published version cannot take effect in the past.',
  EFFECTIVE_BEFORE_PREVIOUS: 'Choose a date on or after the date the previous version takes effect.',
};

/** A company-local day (YYYY-MM-DD) in words that read the same in every market: "1 November 2026". */
export const dayText = (day: string | null | undefined) =>
  day && /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${day}T00:00:00Z`),
      )
    : '—';

/** How a published version stands on `today`, as a phrase ("in effect since 1 November 2026") or a sentence start. */
const effectivePhrase = (version: { effectiveDate: string | null }, today: string) =>
  !version.effectiveDate
    ? 'no effective date yet'
    : version.effectiveDate > today
      ? `takes effect on ${dayText(version.effectiveDate)}`
      : `in effect since ${dayText(version.effectiveDate)}`;
export const effectiveText = (version: { effectiveDate: string | null }, today: string) => {
  const phrase = effectivePhrase(version, today);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
};

/** The settings line for a document: what clients see now, and what is waiting. */
export function documentStatus(document: LegalDocumentSummary, today: string) {
  const parts = [
    document.current
      ? `Version ${document.current.version} ${effectivePhrase(document.current, today)}`
      : 'Not published: clients see no link',
  ];
  if (document.upcoming)
    parts.push(`version ${document.upcoming.version} ${effectivePhrase(document.upcoming, today)}`);
  if (document.draft) parts.push(`draft version ${document.draft.version} in progress`);
  return parts.join('; ') + '.';
}

/** Starter placeholders look like [[Legal name of your business]] (the API refuses to publish while one is left). */
export function placeholdersIn(...texts: string[]) {
  const found = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/\[\[([^\]\n]{0,600})\]\]/g)) found.add(`[[${match[1]}]]`);
    if (text.replace(/\[\[([^\]\n]{0,600})\]\]/g, '').includes('[[')) found.add('[[');
  }
  return [...found];
}

export type LegalBlock =
  { kind: 'heading'; text: string } | { kind: 'paragraph'; text: string } | { kind: 'list'; items: string[] };
/** Plain text to blocks: "## " starts a heading, "- " a list item and a blank line a new paragraph. Nothing is HTML. */
export function legalBlocks(text: string): LegalBlock[] {
  const blocks: LegalBlock[] = [];
  let paragraph: string[] = [],
    list: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
    if (list.length) blocks.push({ kind: 'list', items: list });
    paragraph = [];
    list = [];
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      flush();
      blocks.push({ kind: 'heading', text: line.replace(/^#{1,3}\s+/, '') });
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      if (paragraph.length) {
        blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
        paragraph = [];
      }
      list.push(line.replace(/^[-*]\s+/, ''));
      continue;
    }
    if (list.length) {
      blocks.push({ kind: 'list', items: list });
      list = [];
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

/** The public page of a document, on this site (the API's URL carries the web origin it was configured with). */
export const legalPath = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};
