import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Actor } from '../common/access';
import { record } from '../common/prisma';
import { cents } from '../common/validation';

type Tx = Prisma.TransactionClient;

/**
 * An amount the client owed before the business started using Open Fieldwork. It is outstanding on the client's
 * account (billing, statements and the client balance report) until removed; deposits on account net against it. Set
 * once with optional details, never edited; removing it keeps the record (migration 071) and takes it off the
 * account.
 */
export const initialBalanceInput = z
  .object({
    amountCents: cents.refine((value) => value > 0, 'An initial balance needs an amount'),
    details: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().min(8).max(150),
  })
  .strict();
export type InitialBalanceInput = z.infer<typeof initialBalanceInput>;

const balanceSelect = {
  id: true,
  clientId: true,
  amountCents: true,
  details: true,
  createdAt: true,
  createdById: true,
  removedAt: true,
  removedById: true,
} as const;
type BalanceRow = Prisma.ClientInitialBalanceGetPayload<{ select: typeof balanceSelect }>;

async function withPeople(tx: Tx, companyId: string, rows: BalanceRow[]) {
  const ids = [
    ...new Set(rows.flatMap((row) => [row.createdById, row.removedById]).filter((value): value is string => !!value)),
  ];
  const people = new Map(
    (await tx.user.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, name: true } })).map(
      (user) => [user.id, user.name],
    ),
  );
  return rows.map(({ createdById, removedById, ...row }) => ({
    ...row,
    createdBy: people.get(createdById) ?? null,
    removedBy: removedById ? (people.get(removedById) ?? null) : null,
  }));
}

/** The client's standing initial balances (one, or two after a merge), oldest first, and their sum. */
export async function standingInitialBalances(tx: Tx, companyId: string, clientId: string) {
  const rows = await tx.clientInitialBalance.findMany({
    where: { companyId, clientId, removedAt: null },
    select: balanceSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return {
    initialBalances: await withPeople(tx, companyId, rows),
    initialBalanceCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
  };
}

export async function setInitialBalance(tx: Tx, actor: Actor, clientId: string, input: InitialBalanceInput) {
  const { companyId } = actor;
  const details = input.details || null;
  const existing = await tx.clientInitialBalance.findUnique({
    where: { companyId_idempotencyKey: { companyId, idempotencyKey: input.idempotencyKey } },
    select: balanceSelect,
  });
  if (existing) {
    if (existing.clientId !== clientId || existing.amountCents !== input.amountCents || existing.details !== details)
      throw new ConflictException('Idempotency key already used with different initial balance details');
    return (await withPeople(tx, companyId, [existing]))[0];
  }
  const [client] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Client" WHERE id = ${clientId} AND "companyId" = ${companyId} FOR UPDATE`;
  if (!client) throw new NotFoundException('Client not found');
  if (await tx.clientInitialBalance.count({ where: { companyId, clientId, removedAt: null } }))
    throw new ConflictException({
      message: 'This client already has an initial balance. Delete it to set a different one.',
      code: 'INITIAL_BALANCE_EXISTS',
    });
  const created = await tx.clientInitialBalance.create({
    data: {
      companyId,
      clientId,
      amountCents: input.amountCents,
      details,
      idempotencyKey: input.idempotencyKey,
      createdById: actor.id,
    },
    select: balanceSelect,
  });
  await record(tx, actor, 'client.initial_balance_set', 'client', clientId, {
    initialBalanceId: created.id,
    amountCents: created.amountCents,
    details,
  });
  return (await withPeople(tx, companyId, [created]))[0];
}

/** Takes the initial balance off the client's account; the record stays. Removing it again changes nothing. */
export async function removeInitialBalance(tx: Tx, actor: Actor, clientId: string, id: string) {
  const { companyId } = actor;
  const [row] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "ClientInitialBalance" WHERE id = ${id} AND "companyId" = ${companyId} AND "clientId" = ${clientId} FOR UPDATE`;
  if (!row) throw new NotFoundException('Initial balance not found');
  const current = await tx.clientInitialBalance.findUniqueOrThrow({ where: { id }, select: balanceSelect });
  if (current.removedAt) return (await withPeople(tx, companyId, [current]))[0];
  const removed = await tx.clientInitialBalance.update({
    where: { id },
    data: { removedAt: new Date(), removedById: actor.id },
    select: balanceSelect,
  });
  await record(tx, actor, 'client.initial_balance_removed', 'client', removed.clientId, {
    initialBalanceId: id,
    amountCents: removed.amountCents,
  });
  return (await withPeople(tx, companyId, [removed]))[0];
}
