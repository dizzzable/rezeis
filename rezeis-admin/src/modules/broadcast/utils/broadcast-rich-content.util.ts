/**
 * A broadcast's picture and buttons, as the cabinet feed and the letter carry
 * them (completeness C3).
 *
 * ── Why this is not the Telegram shape ────────────────────────────────────
 *
 * Telegram gets the media by `file_id` and the buttons as an inline keyboard.
 * Neither travels: a `file_id` means something to the bot that uploaded it and
 * to nobody else, and a callback button (`menu:new`) means something to the bot
 * and to nothing outside the chat. So the feed row and the letter used to carry
 * the title and the text and nothing else — a photo announcement reached the
 * cabinet and the inbox as a caption with no photo.
 *
 * What does travel is an ADDRESS: the copy of the upload the panel now keeps
 * under `/uploads/broadcast/<file>`, or the https link the operator gave in the
 * «Ссылка» mode (Telegram fetched the file from it, so can a browser). A bare
 * `file_id` typed by hand has no address, and those broadcasts stay text-only
 * outside Telegram — said so in the compose form.
 *
 * Buttons travel when they are LINKS: an https url as it is, and a Mini App
 * path (`webAppPath`, the promo's `/promo?code=…`) as a path inside the
 * cabinet. A callback-only button is dropped — there is no chat to answer it.
 */
import type { NotifyButton } from '../../notifications/services/bot-notifier.client';

/** What the cabinet draws: a picture, a looping GIF, or a player. */
export type BroadcastFeedMediaKind = 'image' | 'video' | 'animation';

export interface BroadcastFeedMedia {
  /** `/uploads/broadcast/<file>` (served by the panel and proxied by the cabinet) or an https URL. */
  readonly url: string;
  readonly kind: BroadcastFeedMediaKind;
}

export interface BroadcastLinkButton {
  readonly label: string;
  /** An https URL, or a cabinet path starting with `/`. */
  readonly url: string;
}

/** Where the panel keeps its copy of an uploaded broadcast file. */
export const BROADCAST_UPLOAD_PREFIX = '/uploads/broadcast/';

/** The panel's own copy: `/uploads/broadcast/<file>`, one safe file name, no traversal. */
const BROADCAST_UPLOAD_URL = /^\/uploads\/broadcast\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

const MEDIA_KINDS: readonly BroadcastFeedMediaKind[] = ['image', 'video', 'animation'];

/** True for a stored upload path of this module. */
export function isBroadcastUploadUrl(value: string): boolean {
  return BROADCAST_UPLOAD_URL.test(value) && !value.includes('..');
}

/** An absolute https address with no credentials in it, or `null`. */
function httpsUrlOrNull(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The media a feed row and a letter can show, or `null` when there is no
 * address for it.
 *
 * `mediaUrl` (the upload copy, written by the compose form after an upload)
 * wins; otherwise a `mediaFileId` that is itself an https link — the «Ссылка»
 * mode stores the link in that field — is the address. The kind is the stored
 * `mediaKind` when it is one of ours; else a video is a video, and a photo is
 * a GIF when its address says so.
 */
export function resolveBroadcastMedia(
  payload: Record<string, unknown> | null | undefined,
): BroadcastFeedMedia | null {
  const mediaType = payload?.mediaType;
  if (mediaType !== 'photo' && mediaType !== 'video') return null;
  const stored = typeof payload?.mediaUrl === 'string' ? payload.mediaUrl.trim() : '';
  const fileId = typeof payload?.mediaFileId === 'string' ? payload.mediaFileId.trim() : '';
  const url =
    stored.length > 0 && isBroadcastUploadUrl(stored)
      ? stored
      : (stored.length > 0 ? httpsUrlOrNull(stored) : null) ??
        (fileId.length > 0 ? httpsUrlOrNull(fileId) : null);
  if (url === null) return null;
  const declared = payload?.mediaKind;
  const kind: BroadcastFeedMediaKind =
    typeof declared === 'string' && (MEDIA_KINDS as readonly string[]).includes(declared)
      ? (declared as BroadcastFeedMediaKind)
      : mediaType === 'video'
        ? 'video'
        : /\.gif(?:$|[?#])/i.test(url)
          ? 'animation'
          : 'image';
  return { url, kind };
}

/**
 * The relay's buttons as links: https urls as they are, Mini App paths as
 * cabinet paths, callback-only buttons dropped.
 */
export function broadcastLinkButtons(buttons: readonly NotifyButton[]): BroadcastLinkButton[] {
  const links: BroadcastLinkButton[] = [];
  for (const button of buttons) {
    const label = button.text.trim();
    if (label.length === 0) continue;
    const absolute = typeof button.url === 'string' ? httpsUrlOrNull(button.url.trim()) : null;
    if (absolute !== null) {
      links.push({ label, url: absolute });
      continue;
    }
    const path = button.webAppPath?.trim() ?? '';
    if (path.startsWith('/') && !path.startsWith('//')) {
      links.push({ label, url: path });
    }
    // `callbackData` alone: a Telegram-only button, nothing to link to.
  }
  return links;
}

/**
 * The keys a broadcast feed row gets on top of its text — none at all when the
 * broadcast has no media address and no link buttons, so a text post's row is
 * exactly what it always was.
 */
export function broadcastFeedExtras(
  media: BroadcastFeedMedia | null,
  buttons: readonly BroadcastLinkButton[],
): { media?: BroadcastFeedMedia; buttons?: BroadcastLinkButton[] } {
  return {
    ...(media !== null ? { media: { url: media.url, kind: media.kind } } : {}),
    ...(buttons.length > 0 ? { buttons: buttons.map((b) => ({ label: b.label, url: b.url })) } : {}),
  };
}

/**
 * A feed address made absolute for a letter, or `null` when it cannot be.
 *
 * An https URL stays. A cabinet path joins the cabinet's address (`cabinetBase`)
 * and is dropped without it — a link to the admin panel would be wrong. An
 * upload path goes through `resolveUpload` (the shared email-image resolver:
 * the cabinet first, which proxies `/uploads/broadcast/`, then the panel's
 * public site).
 */
export function absoluteEmailLink(
  url: string,
  cabinetBase: string | null,
  resolveUpload: (path: string) => string | null,
): string | null {
  if (/^https:\/\//i.test(url)) return url;
  if (isBroadcastUploadUrl(url)) return resolveUpload(url);
  if (url.startsWith('/') && !url.startsWith('//')) {
    return cabinetBase === null ? null : `${cabinetBase}${url}`;
  }
  return null;
}
