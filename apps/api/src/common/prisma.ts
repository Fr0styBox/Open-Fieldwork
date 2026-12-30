import { Global, Injectable, Module, OnModuleDestroy, OnModuleInit, ConflictException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
  /** A serializable transaction retried on conflicts; 10 s unless a longer timeout is given. */
  async serial<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options: { timeout?: number } = {}): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await this.$transaction(fn, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: options.timeout ?? 10000,
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' ||
            error.code === 'P2002' ||
            (error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code))))
        ) {
          if (attempt === 3) {
            if (error.code === 'P2002') throw error;
            throw new ConflictException('Concurrent update; retry the request');
          }
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Concurrent update');
  }
}
/** An audit entry; a null actor id records an automatic action (an online booking, a scheduled check). */
export async function record(
  tx: Prisma.TransactionClient,
  user: { id: string | null; companyId: string },
  action: string,
  entityType: string,
  entityId: string,
  metadata?: Prisma.InputJsonObject,
) {
  await tx.auditLog.create({
    data: {
      companyId: user.companyId,
      actorId: user.id,
      action,
      entityType,
      entityId,
      metadata,
    },
  });
}
export async function enqueue(
  tx: Prisma.TransactionClient,
  companyId: string,
  type: string,
  payload: Prisma.InputJsonObject,
) {
  return tx.outboxEvent.create({ data: { companyId, type, payload } });
}
@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class DatabaseModule {}
