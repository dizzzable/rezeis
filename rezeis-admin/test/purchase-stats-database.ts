import assert from 'node:assert/strict';
import { after, before } from 'node:test';

import { Prisma } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';

class Rollback extends Error {}

/** The query must exercise PostgreSQL's date, numeric and JSON semantics.
 * Share one client per test file, isolate every case in a rolled back transaction. */
export function purchaseStatsDatabase(url: string | undefined) {
  let db: PrismaService;
  before(async () => {
    if (!url) return;
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.$connect();
  });
  after(async () => {
    await db?.$disconnect();
  });

  return async function withPurchases<T>(read: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    let result!: T;
    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRaw`TRUNCATE "users" CASCADE`;
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/New_York'`;
      result = await read(tx);
      throw new Rollback();
    }, { timeout: 30_000 }), Rollback);
    return result;
  };
}
