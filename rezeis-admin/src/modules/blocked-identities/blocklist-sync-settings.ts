/**
 * `settings.blacklist_sync_settings` — the remote blocklist sync's own
 * settings, as stored.
 *
 * `{ enabled?: boolean, url?: string }`. An absent key, and any value of the
 * wrong kind, reads as the default: the SCHEDULED sync is OFF and the source
 * is the upstream list. Off by default is the only safe default here — a
 * fresh install must not start refusing strangers because a column exists.
 *
 * Writing belongs to the sync service, through `mutateSettingsRow`; this
 * reads.
 */

/** Where the upstream list is published, with the reasons. */
export const REMOTE_BLOCKLIST_DEFAULT_URL =
  'https://raw.githubusercontent.com/remnashop/blacklist/main/blacklist.txt';

/** The settings the next run will use. */
export interface BlocklistSyncSettings {
  /**
   * Whether the SCHEDULED sync runs.
   *
   * A manual run always runs: an operator pressing the button has said so,
   * and a switch about the schedule has nothing to say about that.
   */
  readonly enabled: boolean;
  /** Where the list is fetched from. */
  readonly url: string;
}

/** What a PATCH may change. An omitted field keeps what is stored. */
export interface BlocklistSyncSettingsPatch {
  readonly enabled?: boolean;
  readonly url?: string;
}

/** Reads the stored settings, filling in the defaults for absent keys. */
export function readBlocklistSyncSettings(raw: unknown): BlocklistSyncSettings {
  const source =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const enabled = source['enabled'];
  const url = source['url'];
  return {
    enabled: enabled === true,
    url:
      typeof url === 'string' && url.trim().length > 0
        ? url.trim()
        : REMOTE_BLOCKLIST_DEFAULT_URL,
  };
}
