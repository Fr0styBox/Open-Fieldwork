import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { parse } from '../common/validation';
import { portalWebOrigin } from '../portal/portal-links';
import { localDate } from '../time/time-policy';
import { starterDraft } from './legal-drafts';
import {
  createInput,
  draftInput,
  inEffect,
  LEGAL_KINDS,
  LEGAL_SLUGS,
  LEGAL_TITLES,
  LegalKind,
  kindOfSlug,
  placeholdersIn,
  PUBLISH_MESSAGES,
  publishInput,
  publishProblems,
} from './legal-policy';

type Tx = Prisma.TransactionClient;

/**
 * Versioned Privacy Policy, Client Hub Terms and Data Retention and Deletion Policy. Administrators draft, edit,
 * publish and discard drafts; published versions are immutable and public from their effective date; clients accept
 * Client Hub Terms that ask for it in the client hub.
 */
const person = { select: { id: true, name: true } } as const;
const versionSelect = {
  id: true,
  kind: true,
  version: true,
  status: true,
  title: true,
  effectiveDate: true,
  requiresAcknowledgment: true,
  changeSummary: true,
  startedFrom: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
  publishedAt: true,
  createdBy: person,
  updatedBy: person,
  publishedBy: person,
} as const;
type VersionRow = Prisma.LegalDocumentVersionGetPayload<{ select: typeof versionSelect }>;

async function companyOf(tx: Tx, companyId: string) {
  return tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { id: true, name: true, timeZone: true, clientHubKey: true },
  });
}
export const legalUrl = (hubKey: string, kind: LegalKind) =>
  `${portalWebOrigin()}/legal/${hubKey}/${LEGAL_SLUGS[kind]}`;

/** The documents in effect today, for links on the client hub, request forms and the public pages. */
export async function legalLinks(tx: Tx, companyId: string, now = new Date()) {
  const company = await companyOf(tx, companyId);
  const today = localDate(now, company.timeZone);
  const published = await tx.legalDocumentVersion.findMany({
    where: { companyId, status: 'PUBLISHED' },
    select: { id: true, kind: true, version: true, title: true, effectiveDate: true, requiresAcknowledgment: true },
  });
  return LEGAL_KINDS.flatMap((kind) => {
    const current = inEffect(
      published.filter((row) => row.kind === kind),
      today,
    ).current;
    return current
      ? [
          {
            kind,
            title: current.title,
            version: current.version,
            effectiveDate: current.effectiveDate,
            url: legalUrl(company.clientHubKey, kind),
          },
        ]
      : [];
  });
}

/** Settings: each document with the version in effect, the next scheduled one, its draft and its published history. */
export async function legalOverview(tx: Tx, companyId: string, now = new Date()) {
  const company = await companyOf(tx, companyId);
  const today = localDate(now, company.timeZone);
  const rows = await tx.legalDocumentVersion.findMany({
    where: { companyId },
    select: versionSelect,
    orderBy: [{ kind: 'asc' }, { version: 'desc' }],
  });
  const counts = await tx.legalAcknowledgment.groupBy({
    by: ['versionId'],
    where: { companyId },
    _count: { _all: true },
  });
  const accepted = new Map(counts.map((row) => [row.versionId, row._count._all]));
  const present = (row: VersionRow) => ({ ...row, acknowledgments: accepted.get(row.id) ?? 0 });
  return {
    today,
    timeZone: company.timeZone,
    documents: LEGAL_KINDS.map((kind) => {
      const versions = rows.filter((row) => row.kind === kind);
      const published = versions.filter((row) => row.status === 'PUBLISHED');
      const { current, upcoming } = inEffect(published, today);
      const draft = versions.find((row) => row.status === 'DRAFT') ?? null;
      return {
        kind,
        title: LEGAL_TITLES[kind],
        publicUrl: legalUrl(company.clientHubKey, kind),
        current: current ? present(current) : null,
        upcoming: upcoming ? present(upcoming) : null,
        draft: draft ? present(draft) : null,
        history: published.map(present),
        capabilities: {
          canStart: !draft,
          canCopyPrevious: !draft && published.length > 0,
          canAskForAcceptance: kind === 'CLIENT_HUB_TERMS',
        },
      };
    }),
  };
}

/** One version with its text, the placeholders still in it and, for a draft, what would stop it being published today. */
export async function legalVersion(tx: Tx, companyId: string, id: string, now = new Date()) {
  const row = await tx.legalDocumentVersion.findFirst({
    where: { id, companyId },
    select: { ...versionSelect, body: true },
  });
  if (!row) throw new NotFoundException('Legal document version not found');
  const company = await companyOf(tx, companyId);
  const today = localDate(now, company.timeZone);
  const acknowledgments = await tx.legalAcknowledgment.count({ where: { companyId, versionId: id } });
  const latest = row.status === 'DRAFT' ? await latestEffective(tx, companyId, row.kind) : null;
  const effective = row.effectiveDate ?? today;
  return {
    ...row,
    publicUrl: legalUrl(company.clientHubKey, row.kind as LegalKind),
    today,
    acknowledgments,
    placeholders: placeholdersIn(row.title, row.body),
    ...(row.status === 'DRAFT'
      ? {
          publishProblems: publishProblems(row, effective, today, latest),
          earliestEffectiveDate: latest && latest > today ? latest : today,
        }
      : {}),
  };
}

async function latestEffective(tx: Tx, companyId: string, kind: string) {
  const row = await tx.legalDocumentVersion.findFirst({
    where: { companyId, kind, status: 'PUBLISHED' },
    orderBy: [{ effectiveDate: 'desc' }],
    select: { effectiveDate: true },
  });
  return row?.effectiveDate ?? null;
}
/** A draft is edited under the company row lock, so two administrators' saves and publishes queue one after the other. */
async function lockedDraft(tx: Tx, companyId: string, id: string, revision: number) {
  await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${companyId} FOR UPDATE`;
  const row = await tx.legalDocumentVersion.findFirst({
    where: { id, companyId },
    select: {
      id: true,
      kind: true,
      version: true,
      status: true,
      revision: true,
      title: true,
      body: true,
      requiresAcknowledgment: true,
    },
  });
  if (!row) throw new NotFoundException('Legal document version not found');
  if (row.status !== 'DRAFT')
    throw new ConflictException({
      code: 'VERSION_PUBLISHED',
      message: 'This version is published and cannot change. Start a new draft instead.',
    });
  if (row.revision !== revision)
    throw new ConflictException({
      code: 'STALE_REVISION',
      message: 'Someone else saved this draft in the meantime. Reload it to see their changes.',
    });
  return row;
}

export async function startDraft(tx: Tx, actor: Actor, body: unknown) {
  const input = parse(createInput, body ?? {});
  await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${actor.companyId} FOR UPDATE`;
  const versions = await tx.legalDocumentVersion.findMany({
    where: { companyId: actor.companyId, kind: input.kind },
    select: { version: true, status: true, title: true, body: true, requiresAcknowledgment: true },
    orderBy: { version: 'desc' },
  });
  if (versions.some((row) => row.status === 'DRAFT'))
    throw new ConflictException({
      code: 'DRAFT_EXISTS',
      message: 'This document already has a draft. Edit or discard it first.',
    });
  const previous = versions.find((row) => row.status === 'PUBLISHED');
  if (input.startFrom === 'PREVIOUS' && !previous)
    throw new ConflictException({
      code: 'NO_PUBLISHED_VERSION',
      message: 'There is no published version to copy yet.',
    });
  const source =
    input.startFrom === 'STARTER'
      ? { ...starterDraft(input.kind), requiresAcknowledgment: false }
      : input.startFrom === 'PREVIOUS'
        ? { title: previous!.title, body: previous!.body, requiresAcknowledgment: previous!.requiresAcknowledgment }
        : { title: LEGAL_TITLES[input.kind], body: '', requiresAcknowledgment: false };
  const version = (versions[0]?.version ?? 0) + 1;
  const created = await tx.legalDocumentVersion.create({
    data: {
      companyId: actor.companyId,
      kind: input.kind,
      version,
      title: source.title,
      body: source.body,
      requiresAcknowledgment: source.requiresAcknowledgment,
      startedFrom: input.startFrom,
      createdById: actor.id,
      updatedById: actor.id,
    },
    select: { id: true },
  });
  await record(tx, actor, 'legal_document.draft_started', 'legalDocumentVersion', created.id, {
    kind: input.kind,
    version,
    startedFrom: input.startFrom,
  });
  return created;
}

export async function saveDraft(tx: Tx, actor: Actor, id: string, body: unknown, now = new Date()) {
  const input = parse(draftInput, body ?? {});
  const row = await lockedDraft(tx, actor.companyId, id, input.revision);
  if (input.requiresAcknowledgment && row.kind !== 'CLIENT_HUB_TERMS')
    throw new BadRequestException('Only the Client Hub Terms can ask clients to accept them');
  const { revision: _, ...changes } = input;
  const changed = Object.keys(changes).filter((key) => changes[key as keyof typeof changes] !== undefined);
  await tx.legalDocumentVersion.update({
    where: { id },
    data: { ...changes, revision: row.revision + 1, updatedAt: now, updatedById: actor.id },
  });
  await record(tx, actor, 'legal_document.draft_saved', 'legalDocumentVersion', id, {
    kind: row.kind,
    version: row.version,
    changed,
  });
  return { id };
}

export async function publishDraft(tx: Tx, actor: Actor, id: string, body: unknown, now = new Date()) {
  const input = parse(publishInput, body ?? {});
  const row = await lockedDraft(tx, actor.companyId, id, input.revision);
  const company = await companyOf(tx, actor.companyId);
  const today = localDate(now, company.timeZone);
  const problems = publishProblems(
    row,
    input.effectiveDate,
    today,
    await latestEffective(tx, actor.companyId, row.kind),
  );
  if (problems.length)
    throw new ConflictException({
      code: 'CANNOT_PUBLISH',
      problems,
      message: problems.map((problem) => PUBLISH_MESSAGES[problem]).join('. '),
    });
  await tx.legalDocumentVersion.update({
    where: { id },
    data: {
      status: 'PUBLISHED',
      effectiveDate: input.effectiveDate,
      publishedAt: now,
      publishedById: actor.id,
      revision: row.revision + 1,
      updatedAt: now,
      updatedById: actor.id,
    },
  });
  await record(tx, actor, 'legal_document.published', 'legalDocumentVersion', id, {
    kind: row.kind,
    version: row.version,
    title: row.title,
    effectiveDate: input.effectiveDate,
    requiresAcknowledgment: row.requiresAcknowledgment,
  });
  return { id };
}

export async function discardDraft(tx: Tx, actor: Actor, id: string, body: unknown) {
  const input = parse(z.object({ revision: z.number().int().min(1) }).strict(), body ?? {});
  const row = await lockedDraft(tx, actor.companyId, id, input.revision);
  await tx.legalDocumentVersion.delete({ where: { id } });
  await record(tx, actor, 'legal_document.draft_discarded', 'legalDocumentVersion', id, {
    kind: row.kind,
    version: row.version,
    title: row.title,
  });
  return { id, discarded: true };
}

/** Who accepted a Client Hub Terms version, newest first (the first 500). */
export async function acknowledgmentsOf(tx: Tx, companyId: string, id: string) {
  const row = await tx.legalDocumentVersion.findFirst({
    where: { id, companyId },
    select: { id: true, kind: true, version: true, title: true },
  });
  if (!row) throw new NotFoundException('Legal document version not found');
  const [total, items] = await Promise.all([
    tx.legalAcknowledgment.count({ where: { companyId, versionId: id } }),
    tx.legalAcknowledgment.findMany({
      where: { companyId, versionId: id },
      select: { id: true, acknowledgedAt: true, client: { select: { id: true, name: true } } },
      orderBy: { acknowledgedAt: 'desc' },
      take: 500,
    }),
  ]);
  return { version: row, total, items };
}

/** Public pages: the company's documents in effect, or one document (its current version or an earlier effective one). */
export async function publicLegal(
  tx: Tx,
  hubKey: string,
  slug: string | null,
  version: number | undefined,
  now = new Date(),
) {
  const company = await tx.company.findUnique({
    where: { clientHubKey: hubKey },
    select: { id: true, name: true, timeZone: true },
  });
  if (!company) throw new NotFoundException('This page is not available');
  const today = localDate(now, company.timeZone);
  const published = await tx.legalDocumentVersion.findMany({
    where: { companyId: company.id, status: 'PUBLISHED' },
    select: {
      id: true,
      kind: true,
      version: true,
      title: true,
      body: true,
      effectiveDate: true,
      publishedAt: true,
      changeSummary: true,
    },
  });
  const documents = LEGAL_KINDS.flatMap((kind) => {
    const current = inEffect(
      published.filter((row) => row.kind === kind),
      today,
    ).current;
    return current
      ? [
          {
            kind,
            slug: LEGAL_SLUGS[kind],
            title: current.title,
            version: current.version,
            effectiveDate: current.effectiveDate,
          },
        ]
      : [];
  });
  if (slug === null) return { companyName: company.name, documents };
  const kind = kindOfSlug(slug);
  if (!kind) throw new NotFoundException('This page is not available');
  const { current, earlier, upcoming } = inEffect(
    published.filter((row) => row.kind === kind),
    today,
  );
  const effective = current ? [current, ...earlier] : [];
  const shown = version === undefined ? current : effective.find((row) => row.version === version);
  if (!shown)
    throw new NotFoundException(
      version === undefined ? 'This business has not published this document' : 'This version is not available',
    );
  return {
    companyName: company.name,
    kind,
    slug: LEGAL_SLUGS[kind],
    title: shown.title,
    body: shown.body,
    version: shown.version,
    effectiveDate: shown.effectiveDate,
    changeSummary: shown.changeSummary,
    isCurrent: shown.id === current?.id,
    versions: effective.map((row) => ({
      version: row.version,
      effectiveDate: row.effectiveDate,
      current: row.id === current?.id,
    })),
    upcoming: upcoming ? { version: upcoming.version, effectiveDate: upcoming.effectiveDate } : null,
    documents,
  };
}

/** The client hub: links to the documents in effect and the Client Hub Terms this client still has to accept, if any. */
export async function hubLegal(tx: Tx, companyId: string, clientId: string, now = new Date()) {
  const company = await companyOf(tx, companyId);
  const today = localDate(now, company.timeZone);
  const links = await legalLinks(tx, companyId, now);
  const terms = inEffect(
    await tx.legalDocumentVersion.findMany({
      where: { companyId, kind: 'CLIENT_HUB_TERMS', status: 'PUBLISHED' },
      select: { id: true, version: true, title: true, body: true, effectiveDate: true, requiresAcknowledgment: true },
    }),
    today,
  ).current;
  const pending =
    terms?.requiresAcknowledgment &&
    !(await tx.legalAcknowledgment.findFirst({
      where: { companyId, clientId, versionId: terms.id },
      select: { id: true },
    }))
      ? terms
      : null;
  return {
    documents: links,
    termsToAccept: pending
      ? {
          versionId: pending.id,
          version: pending.version,
          title: pending.title,
          body: pending.body,
          effectiveDate: pending.effectiveDate,
          url: legalUrl(company.clientHubKey, 'CLIENT_HUB_TERMS'),
        }
      : null,
  };
}

type HubAccess = { id: string; companyId: string; clientId: string };
/** Client hub actions (approve, confirm, request, pay) wait until the Client Hub Terms that ask for it are accepted. */
export async function requireAcceptedTerms(tx: Tx, access: HubAccess, now = new Date()) {
  const { termsToAccept } = await hubLegal(tx, access.companyId, access.clientId, now);
  if (termsToAccept)
    throw new ConflictException({
      code: 'TERMS_ACCEPTANCE_REQUIRED',
      versionId: termsToAccept.versionId,
      message: `Please read and accept the ${termsToAccept.title} in your client hub first.`,
    });
}

/** A client accepts the Client Hub Terms in effect through their client hub link; accepting again changes nothing. */
export async function acceptTerms(tx: Tx, access: HubAccess, versionId: string, now = new Date()) {
  const company = await companyOf(tx, access.companyId);
  const today = localDate(now, company.timeZone);
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${access.clientId} AND "companyId" = ${access.companyId} FOR UPDATE`;
  const terms = inEffect(
    await tx.legalDocumentVersion.findMany({
      where: { companyId: access.companyId, kind: 'CLIENT_HUB_TERMS', status: 'PUBLISHED' },
      select: { id: true, version: true, effectiveDate: true, requiresAcknowledgment: true },
    }),
    today,
  ).current;
  if (!terms || terms.id !== versionId || !terms.requiresAcknowledgment)
    throw new ConflictException({
      code: 'TERMS_NOT_CURRENT',
      message: 'These terms are not the ones in effect. Reload the client hub.',
    });
  const existing = await tx.legalAcknowledgment.findFirst({
    where: { companyId: access.companyId, clientId: access.clientId, versionId },
    select: { id: true, acknowledgedAt: true },
  });
  if (existing) return { versionId, acknowledgedAt: existing.acknowledgedAt };
  const created = await tx.legalAcknowledgment.create({
    data: {
      companyId: access.companyId,
      versionId,
      clientId: access.clientId,
      portalAccessId: access.id,
      acknowledgedAt: now,
    },
    select: { acknowledgedAt: true },
  });
  await record(tx, { id: null, companyId: access.companyId }, 'legal_document.accepted', 'client', access.clientId, {
    versionId,
    kind: 'CLIENT_HUB_TERMS',
    version: terms.version,
    portalAccessId: access.id,
  });
  return { versionId, acknowledgedAt: created.acknowledgedAt };
}
