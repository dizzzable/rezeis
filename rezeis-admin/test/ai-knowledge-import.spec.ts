import 'reflect-metadata';

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';

import type { PrismaService } from '../src/common/prisma/prisma.service';
import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { AdminAiInstructionController } from '../src/modules/ai-config/controllers/admin-ai-instruction.controller';
import {
  KNOWLEDGE_FILES,
  planKnowledgeImport,
  type KnowledgeFileRead,
} from '../src/modules/ai-config/knowledge-import';
import {
  AiInstructionService,
  type KnowledgeImportResult,
} from '../src/modules/ai-config/services/ai-instruction.service';
import { RbacGuard } from '../src/modules/rbac/guards/rbac.guard';

/**
 * «Импортировать недостающие» and the first seed of AI instructions from
 * `knowledge/`.
 *
 * The contract the operator relies on: an entry that already exists is never
 * overwritten or deleted — an import only ever adds the files whose slug is
 * missing, and adds them as drafts. The route's gate (`settings:edit`, from
 * the class) is pinned in `ai-config.controllers.spec.ts` with the rest of the
 * controller's table.
 */

function read(content: string | null): KnowledgeFileRead[] {
  return KNOWLEDGE_FILES.map((spec) => ({ spec, content }));
}

describe('planKnowledgeImport', () => {
  it('lists every file in the knowledge folder', () => {
    // The seeder used to name four of seven; a file added to the folder and
    // not to the list would be read by nothing again.
    const dir = join(__dirname, '..', 'knowledge');
    const onDisk = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((entry) => entry.endsWith('.md'))
      .map((entry) => entry.split('\\').join('/'))
      .sort();
    assert.deepStrictEqual(KNOWLEDGE_FILES.map((spec) => spec.path).sort(), onDisk);
    assert.equal(new Set(KNOWLEDGE_FILES.map((spec) => spec.slug)).size, KNOWLEDGE_FILES.length);
  });

  it('seeds an empty table with every file, the business-fact files as drafts', () => {
    const plan = planKnowledgeImport(read('# Text'), [], 'seed');
    assert.equal(plan.create.length, KNOWLEDGE_FILES.length);
    assert.deepStrictEqual(plan.skipped, []);
    const off = plan.create.filter((row) => !row.isActive).map((row) => row.slug);
    assert.deepStrictEqual(off, ['service-faq', 'service-tariffs']);
    assert.deepStrictEqual(
      plan.create.map((row) => row.orderIndex),
      KNOWLEDGE_FILES.map((spec) => spec.orderIndex),
    );
  });

  it('never plans to touch a slug that exists, whatever its row says', () => {
    const existing = [
      { slug: 'happ', orderIndex: 3 },
      { slug: 'troubleshooting', orderIndex: 9 },
    ];
    const plan = planKnowledgeImport(read('# Text'), existing, 'import');
    assert.ok(!plan.create.some((row) => row.slug === 'happ' || row.slug === 'troubleshooting'));
    assert.deepStrictEqual(
      plan.skipped.filter((item) => item.reason === 'exists').map((item) => item.slug),
      ['happ', 'troubleshooting'],
    );
  });

  it('adds what is missing as drafts after the last existing entry', () => {
    const plan = planKnowledgeImport(read('# Text'), [{ slug: 'happ', orderIndex: 12 }], 'import');
    assert.equal(plan.create.length, KNOWLEDGE_FILES.length - 1);
    assert.ok(plan.create.every((row) => row.isActive === false));
    assert.deepStrictEqual(
      plan.create.map((row) => row.orderIndex),
      plan.create.map((_, index) => 13 + index),
    );
  });

  it('skips files that are absent or empty, and says which', () => {
    const files: KnowledgeFileRead[] = KNOWLEDGE_FILES.map((spec, index) => ({
      spec,
      content: index === 0 ? null : index === 1 ? '  \n ' : '# Text',
    }));
    const plan = planKnowledgeImport(files, [], 'import');
    assert.deepStrictEqual(plan.skipped, [
      { slug: KNOWLEDGE_FILES[0].slug, reason: 'missing_file' },
      { slug: KNOWLEDGE_FILES[1].slug, reason: 'empty_file' },
    ]);
    assert.equal(plan.create.length, KNOWLEDGE_FILES.length - 2);
  });
});

/** The narrow Prisma surface `importMissing` uses, recording every write. */
function buildPrisma(rows: Array<{ slug: string; orderIndex: number }>, conflicting: readonly string[] = []) {
  const writes: { createMany: unknown[]; audit: unknown[]; update: number; delete: number } = {
    createMany: [],
    audit: [],
    update: 0,
    delete: 0,
  };
  const tx = {
    aiInstruction: {
      findMany: async () => rows,
      createMany: async (args: { data: Array<{ slug: string }>; skipDuplicates: boolean }) => {
        writes.createMany.push(args);
        // ON CONFLICT DO NOTHING: a row a concurrent request inserted is not counted.
        return { count: args.data.filter((row) => !conflicting.includes(row.slug)).length };
      },
      update: async () => {
        writes.update += 1;
      },
      updateMany: async () => {
        writes.update += 1;
      },
      upsert: async () => {
        writes.update += 1;
      },
      delete: async () => {
        writes.delete += 1;
      },
      deleteMany: async () => {
        writes.delete += 1;
      },
    },
    adminAuditLog: {
      create: async (args: unknown) => {
        writes.audit.push(args);
      },
    },
  };
  const prisma = {
    $transaction: async <T>(run: (client: typeof tx) => Promise<T>) => run(tx),
  };
  return { prisma: prisma as unknown as PrismaService, writes };
}

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** A knowledge folder holding only the named files. */
function knowledgeFolder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rezeis-knowledge-'));
  tempDirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content, 'utf8');
  }
  return dir;
}

class TestableAiInstructionService extends AiInstructionService {
  public constructor(
    prisma: PrismaService,
    private readonly dir: string,
  ) {
    super(prisma);
  }

  protected override knowledgeDir(): string {
    return this.dir;
  }
}

const ADMIN: CurrentAdminInterface = {
  id: 'admin-7',
  login: 'root',
  email: null,
  name: null,
  role: UserRole.ADMIN,
  isActive: true,
  tokenVersion: 1,
  createdAt: new Date(0),
  lastLoginAt: null,
  lastLoginIp: null,
  rbacRoleId: null,
  mustChangePassword: false,
};
const META = { requestId: 'req-1', remoteAddress: '10.0.0.1', userAgent: 'spec' };

describe('AiInstructionService.importMissing', () => {
  it('adds only the missing files, as drafts, and never updates or deletes', async () => {
    const dir = knowledgeFolder({
      'apps/happ.md': '# Happ shipped text',
      'vpn/troubleshooting.md': '# Troubleshooting',
      'service/faq.md': '# FAQ',
    });
    const { prisma, writes } = buildPrisma([{ slug: 'happ', orderIndex: 4 }]);
    const service = new TestableAiInstructionService(prisma, dir);

    const result = await service.importMissing({ currentAdmin: ADMIN, requestMetadata: META });

    assert.equal(result.added, 2);
    assert.deepStrictEqual(result.addedSlugs, ['troubleshooting', 'service-faq']);
    // 1 existing + 4 files not in the folder.
    assert.equal(result.skipped, 5);
    assert.equal(writes.update, 0, 'an import updated an existing entry');
    assert.equal(writes.delete, 0, 'an import deleted an entry');
    const [call] = writes.createMany as Array<{ data: Array<Record<string, unknown>>; skipDuplicates: boolean }>;
    assert.equal(call.skipDuplicates, true, 'without ON CONFLICT DO NOTHING a race could fail or clobber');
    assert.deepStrictEqual(
      call.data.map((row) => [row.slug, row.isActive, row.orderIndex]),
      [
        ['troubleshooting', false, 5],
        ['service-faq', false, 6],
      ],
    );
  });

  it('counts a row the database refused as skipped, not added', async () => {
    const dir = knowledgeFolder({ 'vpn/troubleshooting.md': '# T', 'service/faq.md': '# F' });
    const { prisma } = buildPrisma([], ['service-faq']);
    const service = new TestableAiInstructionService(prisma, dir);

    const result = await service.importMissing({ currentAdmin: ADMIN, requestMetadata: META });

    assert.equal(result.added, 1);
    assert.equal(result.skipped, KNOWLEDGE_FILES.length - 1);
  });

  it('writes one audit event with the actor, the request and the outcome', async () => {
    const dir = knowledgeFolder({ 'vpn/troubleshooting.md': '# T' });
    const { prisma, writes } = buildPrisma([{ slug: 'happ', orderIndex: 1 }]);
    const service = new TestableAiInstructionService(prisma, dir);

    await service.importMissing({ currentAdmin: ADMIN, requestMetadata: META });

    assert.equal(writes.audit.length, 1);
    const audit = writes.audit[0] as { data: Record<string, unknown> };
    assert.equal(audit.data.action, 'ai.instructions.imported');
    assert.deepStrictEqual(audit.data.adminUser, { connect: { id: 'admin-7' } });
    assert.equal(audit.data.ipAddress, '10.0.0.1');
    const metadata = audit.data.metadata as Record<string, unknown>;
    assert.equal(metadata.requestId, 'req-1');
    assert.equal(metadata.added, 1);
    assert.deepStrictEqual(metadata.addedSlugs, ['troubleshooting']);
  });

  it('adds nothing and still answers when everything is there', async () => {
    const dir = knowledgeFolder({ 'apps/happ.md': '# Happ' });
    const { prisma, writes } = buildPrisma([{ slug: 'happ', orderIndex: 1 }]);
    const service = new TestableAiInstructionService(prisma, dir);

    const result = await service.importMissing({ currentAdmin: ADMIN, requestMetadata: META });

    assert.equal(result.added, 0);
    assert.equal(writes.createMany.length, 0);
    assert.equal(writes.audit.length, 1, 'a run that added nothing is still a run');
  });

  it('reads the real knowledge folder by default', () => {
    // The Dockerfile copies `knowledge/` to `/app/knowledge`; in a checkout it
    // sits next to package.json, which is the cwd the specs run from.
    assert.ok(existsSync(join(process.cwd(), 'knowledge', 'vpn', 'troubleshooting.md')));
  });
});

describe('POST admin/ai-instructions/import-missing', () => {
  it('passes the signed-in admin and the request metadata to the service', async () => {
    const calls: unknown[] = [];
    const answer: KnowledgeImportResult = { added: 1, skipped: 6, addedSlugs: ['troubleshooting'], skippedItems: [] };
    const stub = {
      importMissing: async (input: unknown) => {
        calls.push(input);
        return answer;
      },
    } satisfies Pick<AiInstructionService, 'importMissing'>;
    const moduleRef = await Test.createTestingModule({
      providers: [AdminAiInstructionController, { provide: AiInstructionService, useValue: stub }],
    })
      .overrideGuard(AdminJwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RbacGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const controller = moduleRef.get(AdminAiInstructionController);
    const request = {
      headers: { 'x-request-id': 'req-9', 'user-agent': 'spec-agent' },
      ip: '::ffff:192.0.2.4',
      socket: {},
    } as unknown as Parameters<AdminAiInstructionController['importMissing']>[1];

    assert.deepStrictEqual(await controller.importMissing(ADMIN, request), answer);
    assert.deepStrictEqual(calls, [
      {
        currentAdmin: ADMIN,
        requestMetadata: { requestId: 'req-9', remoteAddress: '192.0.2.4', userAgent: 'spec-agent' },
      },
    ]);
  });
});
