import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { buildAdminAuditLogData } from '../../../common/utils/admin-audit-log.util';
import type { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import type { RequestMetadataInterface } from '../../auth/interfaces/request-metadata.interface';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import {
  KNOWLEDGE_FILES,
  planKnowledgeImport,
  type KnowledgeFileRead,
  type KnowledgeImportSkipReason,
} from '../knowledge-import';

export interface AiInstruction {
  id: string;
  title: string;
  slug: string;
  content: string;
  category: string;
  orderIndex: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface CreateAiInstructionInput {
  title: string;
  slug: string;
  content: string;
  category?: string;
  orderIndex?: number;
  /** Learned/imported entries are created as drafts (false) for operator review. */
  isActive?: boolean;
}

/** What «Импортировать недостающие» answers: counts for the toast, slugs for the curious. */
export interface KnowledgeImportResult {
  readonly added: number;
  readonly skipped: number;
  readonly addedSlugs: readonly string[];
  readonly skippedItems: ReadonlyArray<{ readonly slug: string; readonly reason: KnowledgeImportSkipReason }>;
}

interface UpdateAiInstructionInput {
  title?: string;
  slug?: string;
  content?: string;
  category?: string;
  orderIndex?: number;
  isActive?: boolean;
}

/** The one order instructions are listed and read in, by the panel and the ticket assistant alike. */
const INSTRUCTION_ORDER = [{ orderIndex: 'asc' as const }, { createdAt: 'asc' as const }];

@Injectable()
export class AiInstructionService implements OnModuleInit {
  private readonly logger = new Logger(AiInstructionService.name);

  public constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.seedIfEmpty();
  }

  /**
   * The first boot's knowledge: every file in {@link KNOWLEDGE_FILES}, into an
   * empty table only. Later boots never touch the table — new files reach an
   * existing install through {@link importMissing}, on the operator's word.
   */
  private async seedIfEmpty(): Promise<void> {
    const count = await this.prisma.aiInstruction.count();
    if (count > 0) {
      this.logger.log('AiInstruction table already seeded, skipping');
      return;
    }

    this.logger.log('Seeding AiInstruction from knowledge/ directory...');

    const plan = planKnowledgeImport(this.readKnowledgeFiles(), [], 'seed');
    for (const seed of plan.create) {
      try {
        await this.prisma.aiInstruction.create({ data: seed });
        this.logger.log(`Seeded: ${seed.title}`);
      } catch (error: unknown) {
        // Race-safe: the api and worker both run onModuleInit; a concurrent boot
        // may create the same unique slug first. Ignore the duplicate and any
        // per-seed failure so startup never crashes on seeding.
        const message = error instanceof Error ? error.message : 'unknown';
        this.logger.warn(`Skipped seeding "${seed.slug}": ${message}`);
      }
    }

    this.logger.log('AiInstruction seeding complete');
  }

  /**
   * «Импортировать недостающие»: adds, as drafts, the shipped knowledge files
   * whose slug is not in the table. Never updates or deletes a row — see
   * {@link planKnowledgeImport}.
   *
   * `createMany` with `skipDuplicates` is `INSERT … ON CONFLICT DO NOTHING`,
   * so a row another request or a booting worker inserted between the read and
   * the write is skipped by the database rather than overwritten; `added` is
   * what the database says it inserted. The audit row is written in the same
   * transaction: an import is in the log exactly when it happened.
   */
  async importMissing(input: {
    readonly currentAdmin: CurrentAdminInterface;
    readonly requestMetadata: RequestMetadataInterface;
  }): Promise<KnowledgeImportResult> {
    const files = this.readKnowledgeFiles();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.aiInstruction.findMany({ select: { slug: true, orderIndex: true } });
      const plan = planKnowledgeImport(files, existing, 'import');
      const inserted =
        plan.create.length === 0
          ? 0
          : (await tx.aiInstruction.createMany({ data: [...plan.create], skipDuplicates: true })).count;
      const result: KnowledgeImportResult = {
        added: inserted,
        skipped: plan.skipped.length + (plan.create.length - inserted),
        addedSlugs: plan.create.map((row) => row.slug),
        skippedItems: plan.skipped,
      };
      await tx.adminAuditLog.create({
        data: buildAdminAuditLogData({
          action: 'ai.instructions.imported',
          actorId: input.currentAdmin.id,
          requestMetadata: input.requestMetadata,
          metadata: {
            requestId: input.requestMetadata.requestId,
            added: result.added,
            skipped: result.skipped,
            addedSlugs: result.addedSlugs,
            skippedItems: result.skippedItems,
          },
        }),
      });
      return result;
    });
  }

  /**
   * Where the knowledge files are. `/app/knowledge` in the image (the
   * Dockerfile copies the folder; before it did, the seeder found no file in
   * production and seeded nothing), the folder next to `package.json` in a
   * checkout. Protected so a spec can point it at a temporary folder.
   */
  protected knowledgeDir(): string {
    return join(process.cwd(), 'knowledge');
  }

  private readKnowledgeFiles(): KnowledgeFileRead[] {
    const dir = this.knowledgeDir();
    return KNOWLEDGE_FILES.map((spec) => ({ spec, content: this.readKnowledgeFile(join(dir, spec.path)) }));
  }

  private readKnowledgeFile(path: string): string | null {
    if (!existsSync(path)) {
      this.logger.warn(`Knowledge file not found: ${path}`);
      return null;
    }
    return readFileSync(path, 'utf-8');
  }

  async listAll(): Promise<AiInstruction[]> {
    // createdAt breaks ties: entries made before the form sent `orderIndex`
    // all share 0, and an unordered tie would let the list reshuffle between
    // reads — the panel's up/down arrows renumber from the order shown here.
    return this.prisma.aiInstruction.findMany({ orderBy: INSTRUCTION_ORDER });
  }

  async getPublicInstructions(): Promise<AiInstruction[]> {
    return this.prisma.aiInstruction.findMany({
      where: { isActive: true },
      orderBy: INSTRUCTION_ORDER,
    });
  }

  async getById(id: string): Promise<AiInstruction> {
    const instruction = await this.prisma.aiInstruction.findUnique({ where: { id } });
    if (!instruction) {
      throw new NotFoundException(`AiInstruction with id ${id} not found`);
    }
    return instruction;
  }

  async create(input: CreateAiInstructionInput): Promise<AiInstruction> {
    return this.prisma.aiInstruction.create({ data: input });
  }

  async update(id: string, input: UpdateAiInstructionInput): Promise<AiInstruction> {
    await this.getById(id);
    return this.prisma.aiInstruction.update({ where: { id }, data: input });
  }

  async delete(id: string): Promise<void> {
    await this.getById(id);
    await this.prisma.aiInstruction.delete({ where: { id } });
  }
}
