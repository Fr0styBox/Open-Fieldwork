import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { encode } from 'jpeg-js';
import { Actor } from '../common/access';
import { PrismaService } from '../common/prisma';
import { StorageService } from '../storage/storage.module';
import { ChecklistAssetsService } from './checklist-assets.service';

const actor: Actor = {
  id: 'field-a',
  companyId: 'company-a',
  role: 'FIELD',
  name: 'Field',
  email: 'field@example.test',
  hourlyCostCents: 0,
};
const asset = { id: 'asset-a', companyId: 'company-a', instanceId: 'instance-a', fieldId: 'photo', status: 'READY' };
const instance = (status: string, assigned = true) => ({
  visit: { status, assignments: assigned ? [{ userId: actor.id }] : [] },
  assessment: null,
});
const unusedStorage = {
  s3: () => assert.fail('Storage must not be accessed for this retry'),
} as unknown as StorageService;

test('assigned FIELD can retry a ready asset after completion without writing or consulting storage', async () => {
  const db = {
    checklistAsset: { findFirst: async () => asset },
    checklistInstance: { findFirst: async () => instance('COMPLETED') },
    serial: () => assert.fail('Ready retry cannot mutate'),
  };
  const service = new ChecklistAssetsService(db as unknown as PrismaService, unusedStorage);
  assert.deepEqual(await service.complete(actor, asset.id), { id: asset.id, status: 'READY' });
});

test('ready retries still require current assignment and company ownership', async () => {
  const queries: unknown[] = [];
  const db = {
    checklistAsset: {
      findFirst: async ({ where }: { where: { companyId: string } }) => {
        queries.push(where);
        return where.companyId === asset.companyId ? asset : null;
      },
    },
    checklistInstance: { findFirst: async () => instance('COMPLETED', false) },
  };
  const service = new ChecklistAssetsService(db as unknown as PrismaService, unusedStorage);
  await assert.rejects(() => service.complete(actor, asset.id), NotFoundException);
  await assert.rejects(() => service.complete({ ...actor, companyId: 'company-b' }, asset.id), NotFoundException);
  assert.deepEqual(queries, [
    { id: asset.id, companyId: 'company-a' },
    { id: asset.id, companyId: 'company-b' },
  ]);
});

test('pending FIELD upload cannot be sealed after completion and is rejected before storage reads', async () => {
  const db = {
    checklistAsset: { findFirst: async () => ({ ...asset, status: 'PENDING' }) },
    checklistInstance: { findFirst: async () => instance('COMPLETED') },
  };
  const service = new ChecklistAssetsService(db as unknown as PrismaService, unusedStorage);
  await assert.rejects(() => service.complete(actor, asset.id), ForbiddenException);
});

test('transaction recheck permits an already sealed race winner but prevents a pending transition after completion', async () => {
  const bytes = encode({ data: Buffer.from([20, 30, 40, 255]), width: 1, height: 1 }, 80).data;
  for (const currentStatus of ['READY', 'PENDING']) {
    const pending = {
      ...asset,
      status: 'PENDING',
      objectKey: 'pending/a',
      contentType: 'image/jpeg',
      size: bytes.length,
    };
    let transactions = 0;
    const db = {
      checklistAsset: { findFirst: async () => pending },
      checklistInstance: { findFirst: async () => instance('SCHEDULED') },
      serial: async <T>(fn: (tx: unknown) => Promise<T>) => {
        transactions++;
        return fn({
          checklistInstance: { findFirst: async () => instance('COMPLETED') },
          checklistAsset: {
            findFirst: async ({ where }: { where: object }) => {
              assert.deepEqual(where, { id: asset.id, companyId: actor.companyId, instanceId: asset.instanceId });
              return { ...asset, status: currentStatus };
            },
            update: () => assert.fail('Neither branch may change the asset'),
          },
          auditLog: { create: () => assert.fail('Neither branch may create a duplicate audit') },
        });
      },
    };
    const storage = {
      bucket: 'test',
      s3: () => ({
        send: async (command: unknown) => {
          if (command instanceof HeadObjectCommand) return { ContentLength: bytes.length, ContentType: 'image/jpeg' };
          if (command instanceof GetObjectCommand)
            return { ContentLength: bytes.length, Body: { transformToByteArray: async () => bytes } };
          assert.ok(command instanceof PutObjectCommand);
          return {};
        },
      }),
      keepSealed: (_keys: unknown, seal: () => Promise<unknown>) => seal(),
    };
    const service = new ChecklistAssetsService(db as unknown as PrismaService, storage as unknown as StorageService);
    if (currentStatus === 'READY')
      assert.deepEqual(await service.complete(actor, asset.id), { id: asset.id, status: 'READY' });
    else await assert.rejects(() => service.complete(actor, asset.id), ForbiddenException);
    assert.equal(transactions, 1);
  }
});
