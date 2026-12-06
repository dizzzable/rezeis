/**
 * Which files of `rezeis-admin/knowledge/` become AI instructions, and which
 * of them are still missing from the table.
 *
 * Pure — the service reads the files and the rows, this decides — so the rule
 * that matters most is tested as written (`test/ai-knowledge-import.spec.ts`):
 * an entry that already exists is NEVER overwritten or deleted. Once a file is
 * a row, the row is the operator's: edited, switched off, renamed, it stays as
 * they left it. A missing slug is the only thing that adds anything.
 *
 * The seeder used to list four files (happ, incy, flclashx, connection) and
 * ran only into an empty table, so `vpn/troubleshooting.md`,
 * `service/faq.md` and `service/tariffs.md` were read by nothing, and an
 * install seeded before a file existed could never get it.
 */

/** One shipped knowledge file and the instruction it becomes. */
export interface KnowledgeFileSpec {
  /** Path under `knowledge/`, forward slashes. */
  readonly path: string;
  readonly slug: string;
  readonly title: string;
  readonly category: string;
  /** Position on the first seed; an import appends after the operator's entries instead. */
  readonly orderIndex: number;
  /**
   * Whether the FIRST seed turns it on. False for the `service/` files: they
   * state facts about the operator's business — plan names, a 30-day period,
   * payment methods, refunds — written generically for the template, and the
   * assistant would tell customers exactly that. They arrive as drafts for the
   * operator to correct and switch on; live plans and prices reach the
   * assistant through its `get_tariffs` tool anyway.
   */
  readonly activeOnSeed: boolean;
}

export const KNOWLEDGE_FILES: readonly KnowledgeFileSpec[] = [
  { path: 'apps/happ.md', slug: 'happ', title: 'Happ (iOS/Android)', category: 'app', orderIndex: 1, activeOnSeed: true },
  { path: 'apps/incy.md', slug: 'incy', title: 'INCY (iOS/Android/Windows)', category: 'app', orderIndex: 2, activeOnSeed: true },
  { path: 'apps/flclashx.md', slug: 'flclashx', title: 'FlclashX (macOS/iOS)', category: 'app', orderIndex: 3, activeOnSeed: true },
  { path: 'vpn/connection.md', slug: 'connection', title: 'Подключение к VPN', category: 'vpn', orderIndex: 4, activeOnSeed: true },
  {
    path: 'vpn/troubleshooting.md',
    slug: 'troubleshooting',
    title: 'Решение проблем с подключением',
    category: 'vpn',
    orderIndex: 5,
    activeOnSeed: true,
  },
  { path: 'service/faq.md', slug: 'service-faq', title: 'Частые вопросы о сервисе', category: 'service', orderIndex: 6, activeOnSeed: false },
  { path: 'service/tariffs.md', slug: 'service-tariffs', title: 'Тарифы и оплата', category: 'service', orderIndex: 7, activeOnSeed: false },
];

/** A file as read from disk; `null` content means the file is not there. */
export interface KnowledgeFileRead {
  readonly spec: KnowledgeFileSpec;
  readonly content: string | null;
}

export interface KnowledgeImportRow {
  readonly title: string;
  readonly slug: string;
  readonly content: string;
  readonly category: string;
  readonly orderIndex: number;
  readonly isActive: boolean;
}

export type KnowledgeImportSkipReason = 'exists' | 'missing_file' | 'empty_file';

export interface KnowledgeImportPlan {
  readonly create: readonly KnowledgeImportRow[];
  readonly skipped: ReadonlyArray<{ readonly slug: string; readonly reason: KnowledgeImportSkipReason }>;
}

/**
 * The rows to add.
 *
 * `seed` — the first boot, into an empty table: each file at its own position,
 * on or off as {@link KnowledgeFileSpec.activeOnSeed} says.
 *
 * `import` — the operator's «Импортировать недостающие»: every added row is a
 * DRAFT (off) placed after the last existing entry, like the drafts «Обучить
 * на тикетах» makes. The table already has the operator's own knowledge in it;
 * nothing shipped with the panel starts answering customers without them
 * having read it.
 *
 * A slug already in the table is skipped whatever its row says — that is the
 * whole contract.
 */
export function planKnowledgeImport(
  files: readonly KnowledgeFileRead[],
  existing: ReadonlyArray<{ readonly slug: string; readonly orderIndex: number }>,
  mode: 'seed' | 'import',
): KnowledgeImportPlan {
  const taken = new Set(existing.map((row) => row.slug));
  let nextOrder = existing.reduce((max, row) => Math.max(max, row.orderIndex), 0) + 1;
  const create: KnowledgeImportRow[] = [];
  const skipped: { slug: string; reason: KnowledgeImportSkipReason }[] = [];
  for (const file of files) {
    const { spec } = file;
    if (taken.has(spec.slug)) {
      skipped.push({ slug: spec.slug, reason: 'exists' });
      continue;
    }
    if (file.content === null) {
      skipped.push({ slug: spec.slug, reason: 'missing_file' });
      continue;
    }
    const content = file.content.trim();
    if (content.length === 0) {
      skipped.push({ slug: spec.slug, reason: 'empty_file' });
      continue;
    }
    taken.add(spec.slug);
    create.push({
      title: spec.title,
      slug: spec.slug,
      content,
      category: spec.category,
      orderIndex: mode === 'seed' ? spec.orderIndex : nextOrder++,
      isActive: mode === 'seed' ? spec.activeOnSeed : false,
    });
  }
  return { create, skipped };
}
