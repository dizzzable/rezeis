import { randomBytes } from 'node:crypto';

import { describeStrictOutcome } from '../interfaces/remnawave-strict-outcome.interface';
import type { RemnawaveApiService } from './remnawave-api.service';
import { isNumericPanelIdentity } from './stale-panel-link';

/**
 * The SECOND Remnawave profile of a subscription of two parts, as the paths
 * outside profile-sync name it: the cabinet's card read, the link rotation, the
 * device removal, the deletion of a customer.
 *
 * `Subscription.secondRemnawaveId` has one writer, `SecondProfileSyncService`,
 * and it writes the id the 3.x panel answered when the profile was created or
 * found. So the bare string IS the address (`PanelUserRef`): no panel username,
 * no saved link and no 2.x uuid stand behind it, and there is no fallback chain
 * that could resolve it to somebody else's profile. A value that is not a
 * decimal is therefore no reference at all — `null`, never a guess.
 */
export interface SecondPanelProfileColumns {
  /** Optional, as in `PanelIdentityColumns`: a row read without it has no second profile to name. */
  readonly secondRemnawaveId?: string | null;
}

/** The second profile's reference for the Remnawave adapter, or `null` when none is linked. */
export function secondPanelProfileRef(row: SecondPanelProfileColumns | null | undefined): string | null {
  const id = row?.secondRemnawaveId ?? null;
  return id !== null && isNumericPanelIdentity(id) ? id : null;
}

/**
 * A fresh token of the merged link (`/sub/m/<token>`), shaped as
 * `SecondProfileSyncService` mints the first one: 24 random bytes, base64url.
 */
export function mintMergedLinkToken(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * Unbinds one device from the second profile as well, after it was removed
 * from the first.
 *
 * The merged link registers the app's device on BOTH profiles, and the list a
 * customer or an operator removes it from is the first profile's. Left on the
 * second, the device would keep a slot nobody can see or free, and the second
 * part would refuse the next device while the list shows room for it.
 *
 * Best-effort, and it never throws: the device is already gone from the first
 * profile, which is the act the caller answers for. Returns `null` when there
 * is nothing to say — no second profile, the device removed, or `notFound`: it
 * was never bound there, as when the app was given the first part's own link —
 * and otherwise the log-safe reason the slot is still taken, for the caller's
 * log line.
 *
 * The strict delete, not the throwing one: it tells "never bound" from "the
 * panel did not answer", and the first is the ordinary case here, not an error.
 */
export async function removeDeviceFromSecondPanelProfile(
  api: Pick<RemnawaveApiService, 'strictDeleteUserDevice'>,
  row: SecondPanelProfileColumns | null | undefined,
  hwid: string,
): Promise<string | null> {
  const ref = secondPanelProfileRef(row);
  if (ref === null) return null;
  try {
    const outcome = await api.strictDeleteUserDevice(ref, hwid);
    return outcome.kind === 'ok' || outcome.kind === 'notFound' ? null : describeStrictOutcome(outcome);
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}
