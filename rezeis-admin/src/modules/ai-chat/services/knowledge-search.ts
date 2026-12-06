/**
 * Knowledge retrieval for the AI assistant: which parts of the operator's
 * instructions and FAQ a question is about.
 *
 * Pure — no Nest, no Prisma, no network — so the ranking is tested as written
 * (`test/ai-knowledge-search.spec.ts`). The caller loads the documents; this
 * file only cuts them into chunks, scores the chunks against the question and
 * picks what fits the prompt.
 *
 * Deliberately lexical. The knowledge base is a few dozen operator-written
 * pages in Russian and English; an embedding model would be a new dependency,
 * a second provider bill and a second key for the operator to keep, to rank a
 * corpus this size. What makes plain term overlap good enough here:
 *   - normalisation folds the spellings people actually type (case, «ё», the
 *     punctuation and Markdown around words);
 *   - a light suffix stemmer folds the common Russian and English endings, so
 *     «подключиться» finds «Подключение» and "connecting" finds "connection";
 *   - a word in a title or heading weighs more than the same word in the body,
 *     and a rare word more than one every page uses (inverse document
 *     frequency), so «оплата» does not drown in «приложение».
 * If the base ever outgrows that, this is the one function to replace.
 */

export type KnowledgeSource = 'instruction' | 'faq';

/** One stored entry: an AI instruction or an FAQ item. */
export interface KnowledgeDocument {
  readonly source: KnowledgeSource;
  readonly id: string;
  /** Instruction title, or the FAQ question. */
  readonly title: string;
  /** Instruction Markdown, or the FAQ answer. */
  readonly content: string;
}

/** A piece of a document small enough to quote to the model. */
export interface KnowledgeChunk {
  readonly source: KnowledgeSource;
  readonly documentId: string;
  readonly title: string;
  /**
   * The section's heading path inside the document («Не удаётся подключиться ›
   * 2. Перезапусти приложение»), or null for text before the first section.
   */
  readonly heading: string | null;
  readonly text: string;
}

/** A chunk that matched, with the score it was ranked by. */
export interface KnowledgeHit extends KnowledgeChunk {
  readonly score: number;
}

/**
 * The most knowledge text one prompt carries. The same figure the AI chat's
 * prompt builder has always allowed the operator's own context
 * (`AiChatService.buildSystemPrompt`), so a question never makes the system
 * prompt more than twice what the persona alone could.
 */
export const KNOWLEDGE_CONTEXT_CHARS = 8_000;

/** How many chunks one answer is given at most. */
export const KNOWLEDGE_SEARCH_LIMIT = 5;

/** The longest chunk; a longer section is cut at paragraph breaks. */
export const KNOWLEDGE_CHUNK_MAX_CHARS = 1_200;

/** A matched word in the title or heading counts this many body matches. */
const TITLE_WEIGHT = 3;
const BODY_WEIGHT = 1;
/** A prefix match («интерн» ~ «интернет») earns this share of an exact one. */
const PREFIX_FACTOR = 0.5;
/** Neither side of a prefix match may be shorter: «по» must not match «подписка». */
const PREFIX_MIN_CHARS = 4;
/** The stemmer never leaves less than this. */
const MIN_STEM_CHARS = 3;

const CHUNK_SEPARATOR = '\n\n';

/**
 * Words that say nothing about the topic. Compared after normalisation and
 * before stemming. Short on purpose: a stop word that was wrong to drop is a
 * question that finds nothing.
 */
const STOP_WORDS: ReadonlySet<string> = new Set([
  // ru
  'и', 'в', 'во', 'на', 'не', 'ни', 'что', 'как', 'а', 'но', 'с', 'со', 'по', 'к', 'ко', 'у', 'о', 'об', 'из',
  'за', 'для', 'от', 'до', 'же', 'ли', 'бы', 'то', 'это', 'этот', 'эта', 'мне', 'меня', 'мой', 'моя', 'мое',
  'мои', 'я', 'ты', 'вы', 'мы', 'он', 'она', 'оно', 'они', 'его', 'ее', 'их', 'там', 'тут', 'где', 'когда',
  'если', 'или', 'да', 'нет', 'так', 'уже', 'еще', 'очень', 'можно', 'нужно', 'надо', 'есть', 'при', 'про',
  'над', 'под', 'без', 'чтобы', 'чем', 'все', 'всё', 'ну', 'вот', 'какой', 'какая', 'какие', 'почему', 'зачем',
  'сколько', 'тебя', 'вас', 'нам', 'вам', 'себе', 'свой', 'был', 'была', 'было', 'были', 'будет', 'только',
  // en
  'the', 'an', 'to', 'of', 'in', 'on', 'at', 'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did',
  'how', 'what', 'why', 'when', 'where', 'which', 'who', 'my', 'me', 'you', 'your', 'it', 'its', 'this',
  'that', 'for', 'and', 'or', 'but', 'with', 'from', 'can', 'could', 'should', 'would', 'will', 'not', 'no',
  'yes', 'there', 'here', 'have', 'has', 'had', 'get', 'so', 'if', 'about', 'as', 'by', 'please', 'hi',
  'hello', 'am', 'any', 'some',
]);

/** Longest first, so «ения» wins over «я». */
const RU_SUFFIXES: readonly string[] = sortLongestFirst([
  'ениями', 'ениях', 'ением', 'анием', 'остью', 'остей', 'иться', 'аться', 'яться', 'еться',
  'иями', 'ение', 'ения', 'ений', 'ению', 'ении', 'ание', 'ания', 'аний', 'анию', 'ании', 'ость', 'ости',
  'ться', 'ется', 'ются', 'ится', 'ятся',
  'ями', 'ами', 'тся', 'ешь', 'ете', 'ите', 'ить', 'ать', 'ять', 'еть', 'уть', 'ыть', 'ило', 'ила', 'или',
  'ала', 'ало', 'али', 'ела', 'ели', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими',
  'ть', 'ил', 'ал', 'ел', 'ых', 'их', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ый', 'ий', 'ой', 'ей', 'ом', 'ем',
  'ам', 'ям', 'ах', 'ях', 'ов', 'ев', 'ия', 'ию', 'ью', 'ет', 'ют', 'ут', 'ит', 'ат', 'ят',
  'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь', 'й',
]);

const EN_SUFFIXES: readonly string[] = sortLongestFirst([
  'ations', 'ation', 'ments', 'ment', 'ness', 'ings', 'ing', 'ions', 'ion', 'ies', 'ied', 'ers', 'er', 'ed',
  'es', 'ly', 's',
]);

function sortLongestFirst(list: readonly string[]): string[] {
  return [...list].sort((a, b) => b.length - a.length);
}

/**
 * Lower case, «ё» as «е», everything that is not a letter or a digit as a
 * single space. Markdown (`**`, `#`, `|`, list dashes) goes with the rest.
 */
export function normaliseKnowledgeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Strips one common inflectional ending, Russian or English by the word's script. */
export function stemKnowledgeToken(token: string): string {
  let suffixes: readonly string[];
  if (/^[а-я]+$/.test(token)) {
    suffixes = RU_SUFFIXES;
  } else if (/^[a-z]+$/.test(token)) {
    suffixes = EN_SUFFIXES;
  } else {
    // Digits, mixed scripts («iphone15»), other alphabets: left as they are.
    return token;
  }
  for (const suffix of suffixes) {
    if (token.endsWith(suffix) && token.length - suffix.length >= MIN_STEM_CHARS) {
      return token.slice(0, token.length - suffix.length);
    }
  }
  return token;
}

/** The searchable terms of a text, in order, repeats kept. */
export function tokeniseKnowledgeText(text: string): string[] {
  const normalised = normaliseKnowledgeText(text);
  if (normalised.length === 0) return [];
  const terms: string[] = [];
  for (const word of normalised.split(' ')) {
    if (word.length < 2 || STOP_WORDS.has(word)) continue;
    terms.push(stemKnowledgeToken(word));
  }
  return terms;
}

const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/**
 * Cuts one document into chunks: a Markdown instruction at its headings, an
 * FAQ item as a whole. A section longer than {@link KNOWLEDGE_CHUNK_MAX_CHARS}
 * is cut again at paragraph breaks, every piece keeping its heading.
 *
 * Level-1 headings stay out of the heading path: in these documents the `#`
 * line is the page's own name and repeats the instruction title.
 */
export function chunkKnowledgeDocument(document: KnowledgeDocument): KnowledgeChunk[] {
  const title = document.title.trim();
  const chunks: KnowledgeChunk[] = [];
  const push = (heading: string | null, body: string): void => {
    for (const text of splitLongText(body.trim(), KNOWLEDGE_CHUNK_MAX_CHARS)) {
      chunks.push({ source: document.source, documentId: document.id, title, heading, text });
    }
  };

  if (document.source === 'faq') {
    push(null, document.content);
    return chunks;
  }

  const stack: { level: number; text: string }[] = [];
  let lines: string[] = [];
  const flush = (): void => {
    const path = stack.filter((entry) => entry.level > 1).map((entry) => entry.text);
    push(path.length > 0 ? path.join(' › ') : null, lines.join('\n'));
    lines = [];
  };
  for (const line of document.content.split(/\r?\n/)) {
    const match = HEADING_LINE.exec(line);
    if (match === null) {
      lines.push(line);
      continue;
    }
    flush();
    const level = match[1].length;
    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, text: match[2].replace(/[*_`]/g, '').trim() });
  }
  flush();
  return chunks;
}

/** Paragraph-packed pieces of at most `max` characters; empty text gives none. */
function splitLongText(text: string, max: number): string[] {
  if (text.length === 0) return [];
  if (text.length <= max) return [text];
  const pieces: string[] = [];
  let current = '';
  for (const paragraph of text.split(/\n\s*\n/)) {
    const candidate = current.length === 0 ? paragraph : `${current}\n\n${paragraph}`;
    if (candidate.length <= max) {
      current = candidate;
      continue;
    }
    if (current.length > 0) pieces.push(current);
    current = paragraph;
    while (current.length > max) {
      const cut = breakPoint(current, max);
      pieces.push(current.slice(0, cut).trimEnd());
      current = current.slice(cut).trimStart();
    }
  }
  if (current.length > 0) pieces.push(current);
  return pieces;
}

/** Where to cut an over-long paragraph: the last space in the back half, else hard at `max`. */
function breakPoint(text: string, max: number): number {
  const space = text.lastIndexOf(' ', max);
  return space >= max / 2 ? space : max;
}

/** How a chunk is quoted to the model, and what its share of the budget is. */
export function renderKnowledgeChunk(chunk: KnowledgeChunk): string {
  const label = chunk.heading === null ? chunk.title : `${chunk.title} › ${chunk.heading}`;
  return `### ${label}\n${chunk.text}`;
}

/** The chunks as one prompt block; its length is what the budget bounds. */
export function renderKnowledgeForPrompt(chunks: readonly KnowledgeChunk[]): string {
  return chunks.map(renderKnowledgeChunk).join(CHUNK_SEPARATOR);
}

interface IndexedChunk {
  readonly chunk: KnowledgeChunk;
  readonly order: number;
  readonly titleTerms: ReadonlySet<string>;
  readonly bodyTerms: ReadonlyMap<string, number>;
}

/** How a query term met a chunk's terms: exactly, by prefix, or not at all. */
function matchStrength(term: string, terms: Iterable<string>, exact: boolean): number {
  if (exact) return 1;
  for (const candidate of terms) {
    if (
      Math.min(candidate.length, term.length) >= PREFIX_MIN_CHARS &&
      (candidate.startsWith(term) || term.startsWith(candidate))
    ) {
      return PREFIX_FACTOR;
    }
  }
  return 0;
}

/**
 * The chunks that answer `query`, best first: at most `limit` of them, and
 * together — as {@link renderKnowledgeForPrompt} renders them — no longer than
 * `budgetChars`.
 *
 * A chunk that does not fit is skipped rather than ending the list, so a short
 * relevant answer can still follow a long one. Only when the very best chunk
 * alone is over budget is it cut to fit: an answer with the top match cut short
 * beats one with nothing.
 *
 * A query of nothing but stop words and punctuation finds nothing, as does a
 * query no chunk shares a term with: the caller says «nothing found» instead
 * of quoting the first page.
 */
export function searchKnowledgeChunks(
  query: string,
  documents: readonly KnowledgeDocument[],
  options: { readonly limit?: number; readonly budgetChars?: number } = {},
): KnowledgeHit[] {
  const limit = options.limit ?? KNOWLEDGE_SEARCH_LIMIT;
  const budget = options.budgetChars ?? KNOWLEDGE_CONTEXT_CHARS;
  const queryTerms = [...new Set(tokeniseKnowledgeText(query))];
  if (queryTerms.length === 0 || limit <= 0 || budget <= 0) return [];

  const indexed: IndexedChunk[] = documents
    .flatMap((document) => chunkKnowledgeDocument(document))
    .map((chunk, order) => {
      const bodyTerms = new Map<string, number>();
      for (const term of tokeniseKnowledgeText(chunk.text)) {
        bodyTerms.set(term, (bodyTerms.get(term) ?? 0) + 1);
      }
      return {
        chunk,
        order,
        titleTerms: new Set(tokeniseKnowledgeText(`${chunk.title} ${chunk.heading ?? ''}`)),
        bodyTerms,
      };
    });
  if (indexed.length === 0) return [];

  // Per chunk and query term: [title strength, body strength, body count].
  const strengths = indexed.map((entry) =>
    queryTerms.map((term) => {
      const title = matchStrength(term, entry.titleTerms, entry.titleTerms.has(term));
      const count = entry.bodyTerms.get(term) ?? 0;
      const body = matchStrength(term, entry.bodyTerms.keys(), count > 0);
      return { title, body, count };
    }),
  );
  const idf = queryTerms.map((_, termIndex) => {
    const df = strengths.filter((row) => row[termIndex].title > 0 || row[termIndex].body > 0).length;
    return df === 0 ? 0 : Math.log(1 + indexed.length / df);
  });

  const ranked = indexed
    .map((entry, chunkIndex) => {
      let score = 0;
      let matched = 0;
      strengths[chunkIndex].forEach((strength, termIndex) => {
        const bodyWeight = strength.count > 0 ? BODY_WEIGHT * (1 + Math.log(strength.count)) : BODY_WEIGHT;
        const weight = strength.title * TITLE_WEIGHT + strength.body * bodyWeight;
        if (weight > 0) matched += 1;
        score += weight * idf[termIndex];
      });
      // A chunk that meets more of the question's words is the likelier answer.
      const coverage = matched / queryTerms.length;
      return { entry, score: score * (0.5 + 0.5 * coverage) };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.order - b.entry.order);

  const hits: KnowledgeHit[] = [];
  let used = 0;
  for (const candidate of ranked) {
    if (hits.length >= limit) break;
    const chunk = candidate.entry.chunk;
    const separator = hits.length === 0 ? 0 : CHUNK_SEPARATOR.length;
    const cost = renderKnowledgeChunk(chunk).length + separator;
    const score = Math.round(candidate.score * 1000) / 1000;
    if (used + cost <= budget) {
      hits.push({ ...chunk, score });
      used += cost;
    } else if (hits.length === 0) {
      const room = budget - (renderKnowledgeChunk(chunk).length - chunk.text.length) - 1;
      if (room <= 0) break;
      hits.push({ ...chunk, text: `${chunk.text.slice(0, room)}…`, score });
      break;
    }
  }
  return hits;
}
