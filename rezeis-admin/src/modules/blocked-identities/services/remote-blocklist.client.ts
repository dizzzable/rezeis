import { HttpService } from '@nestjs/axios';
import { Injectable, Logger } from '@nestjs/common';
import { BlockedIdentityKind } from '@prisma/client';
import { firstValueFrom } from 'rxjs';

import {
  checkOutboundUrl,
  describeOutboundUrlRefusal,
  guardedAgents,
  systemLookupAll,
} from '../../../common/net/outbound-url';

/**
 * The remote blocklist, fetched and parsed.
 *
 * ── What it reads ──────────────────────────────────────────────────────────
 *
 * The upstream repository publishes the SAME set of entries twice: a plain
 * text file with a reason after a hash, and a CSV with one bare column. The
 * text one is preferred — the reason is what an operator reads to understand
 * WHY somebody is refused ("Ферма аккаунтов: 21 акк. на устройстве") — and the
 * CSV is the fallback for when the text one is not there.
 *
 * ── What it will not do ────────────────────────────────────────────────────
 *
 * It fetches ONE url, through the same outbound policy every other
 * operator-supplied destination goes through, and it parses what came back.
 * It decides nothing: whether the list is believable is the sync's call, and
 * whether to write it is the operator's.
 */
@Injectable()
export class RemoteBlocklistClient {
  private readonly logger = new Logger(RemoteBlocklistClient.name);

  public constructor(private readonly httpService: HttpService) {}

  /**
   * Fetches the list at `url` and parses it.
   *
   * `url` is checked by the outbound policy before a socket is opened, and
   * the request itself goes out through an agent whose DNS lookup classifies
   * every address it is given at the moment of connecting — so a name that
   * answers one thing for the check and another for the request has nothing
   * to exploit. Redirects are not followed and an environment proxy is not
   * used, for the same reason the panel's own webhooks are sent that way.
   */
  public async fetchList(url: string): Promise<ParsedRemoteBlocklist> {
    const target = checkOutboundUrl(url);
    if (!target.ok) {
      throw new RemoteBlocklistError(
        `the blocklist URL was refused: ${describeOutboundUrlRefusal(target.refusal)}`,
      );
    }

    const agents = guardedAgents(systemLookupAll);
    let body: string;
    try {
      const response = await firstValueFrom(
        this.httpService.get(target.url.toString(), {
          responseType: 'text',
          timeout: REMOTE_FETCH_TIMEOUT_MS,
          maxRedirects: 0,
          proxy: false,
          maxContentLength: REMOTE_FETCH_MAX_BYTES,
          maxBodyLength: REMOTE_FETCH_MAX_BYTES,
          httpAgent: agents.httpAgent,
          httpsAgent: agents.httpsAgent,
          headers: { Accept: 'text/plain' },
        }),
      );
      body = typeof response.data === 'string' ? response.data : String(response.data ?? '');
    } catch (error) {
      const refusal = agents.refusal();
      if (refusal !== null) {
        throw new RemoteBlocklistError(
          `the blocklist URL was refused at connect time: ${refusal.host} resolves to ` +
            `${refusal.address}`,
        );
      }
      throw new RemoteBlocklistError(
        `the blocklist could not be fetched: ${(error as Error).message}`,
      );
    }

    if (body.trim().length === 0) {
      throw new RemoteBlocklistError('the blocklist came back empty');
    }
    return parseRemoteBlocklist(body);
  }
}

/** One identity the upstream list names, with the reason it gave. */
export interface RemoteBlocklistEntry {
  readonly kind: BlockedIdentityKind;
  readonly value: string;
  readonly reason: string | null;
}

/** The parsed list: what it names, and what it named that is not an identity. */
export interface ParsedRemoteBlocklist {
  readonly entries: readonly RemoteBlocklistEntry[];
  readonly rejected: ReadonlyArray<{ readonly value: string; readonly reason: string }>;
}

/** The list upstream publishes, with the reasons. */
export const REMOTE_BLOCKLIST_DEFAULT_URL =
  'https://raw.githubusercontent.com/remnashop/blacklist/main/blacklist.txt';

/**
 * How long the fetch may take.
 *
 * The list is a static file on a CDN; a minute is far more than it needs, and
 * a request that hangs longer than that is a network that is not going to
 * answer.
 */
const REMOTE_FETCH_TIMEOUT_MS = 30_000;

/**
 * How large the response may be.
 *
 * The bounded outbound options cap a response at 1 MiB, which the list with
 * its reasons outgrew as it passed ten thousand entries. This one is read
 * from a public file the operator chose, and the entry cap below is the real
 * bound on what it can do — eight megabytes is room for a list several times
 * the size of today's.
 */
const REMOTE_FETCH_MAX_BYTES = 8 * 1024 * 1024;

/**
 * How many entries one list may carry.
 *
 * A cap, not a policy: the upstream list is fifteen thousand entries today
 * and grows by hundreds a week. A hundred thousand is far past any plausible
 * future, and it is what stops a wrong URL from turning into a hundred
 * thousand rows.
 */
export const REMOTE_BLOCKLIST_MAX_ENTRIES = 100_000;

/**
 * Parses the upstream format.
 *
 * Two shapes, one parser:
 *
 *   `2593769 # Шаринг`      — a value, a hash, and the reason after it.
 *   `2593769`               — a bare value (the CSV form).
 *
 * A line that starts with a hash is a comment — the upstream file opens with
 * one that explains its own ordering — and is skipped. A reason may itself
 * contain a hash, so the split is at the FIRST one.
 *
 * The kind is decided by the shape of the value: all digits is a Telegram id,
 * an at-sign makes it an e-mail, and anything else is refused rather than
 * guessed at — the same way the blocklist itself refuses a value it cannot
 * make sense of.
 */
export function parseRemoteBlocklist(raw: string): ParsedRemoteBlocklist {
  const entries: RemoteBlocklistEntry[] = [];
  const rejected: Array<{ value: string; reason: string }> = [];
  const seen = new Set<string>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    const hashAt = trimmed.indexOf('#');
    const before = (hashAt === -1 ? trimmed : trimmed.slice(0, hashAt)).trim();
    const after = hashAt === -1 ? '' : trimmed.slice(hashAt + 1).trim();
    // A line that opens with a hash is a comment, not an entry.
    if (before.length === 0) continue;
    // The CSV header is a column name, not a value.
    if (before.toLowerCase() === 'entry') continue;

    const kind = kindOfRemoteValue(before);
    if (kind === null) {
      rejected.push({ value: before, reason: 'UNRECOGNISED' });
      continue;
    }
    const key = `${kind}:${before.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    entries.push({
      kind,
      value: before,
      reason: after.length > 0 ? after.slice(0, REMOTE_REASON_MAX_LENGTH) : null,
    });
    if (entries.length > REMOTE_BLOCKLIST_MAX_ENTRIES) {
      throw new RemoteBlocklistError(
        `the blocklist carries more than ${REMOTE_BLOCKLIST_MAX_ENTRIES} entries`,
      );
    }
  }

  return { entries, rejected };
}

/** How long a reason may be, to match the column the panel stores it in. */
const REMOTE_REASON_MAX_LENGTH = 500;

/**
 * The kind an upstream value names, or `null` when it names neither.
 *
 * All digits is a Telegram id. Anything with something on BOTH sides of an
 * at-sign is an e-mail — the same shallow test the blocklist's own
 * normaliser applies, so the two agree on what an address is. Everything
 * else — a username (`@durov`), a url, a log line — is refused: the
 * blocklist stores identities a person types at sign-up, and a value that is
 * neither a Telegram id nor an e-mail matches nobody.
 */
function kindOfRemoteValue(value: string): BlockedIdentityKind | null {
  if (/^\d+$/.test(value)) return BlockedIdentityKind.TELEGRAM_ID;
  if (/^[^\s@]+@[^\s@]+$/.test(value)) return BlockedIdentityKind.EMAIL;
  return null;
}

/** A fetch or a parse that failed, named rather than left to a stack trace. */
export class RemoteBlocklistError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RemoteBlocklistError';
  }
}
