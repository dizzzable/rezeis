/**
 * bot-map-payload.interface
 * ─────────────────────────
 * Wire shape returned by `GET /admin/bot-map`. Same data the SPA list view
 * and the React Flow canvas tab consume — composed server-side once so
 * both views agree on every node and every edge. The bot-config payload
 * to reiwa is unchanged; this module is a denormalised admin-only view.
 */

import type { MiniAppTerminal } from '../catalogs/mini-app-terminals.catalog';
import type {
  NotificationCategory,
  MiniAppRoute,
} from '../services/notification-target-resolver';

export type NodeKind =
  | 'graph-screen'
  | 'reply-keyboard'
  | 'notification'
  | 'mini-app-terminal';

export type NodeStatus = 'DRAFT' | 'PUBLISHED' | 'ACTIVE' | 'DISABLED';

export interface BotMapBaseNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly title: string;
  readonly group: string;
  readonly status?: NodeStatus;
}

export interface GraphScreenMapNode extends BotMapBaseNode {
  readonly kind: 'graph-screen';
  readonly shortId: string;
  readonly isRoot: boolean;
  readonly textRu: string;
  readonly textEn: string;
  readonly buttonCount: number;
  /**
   * Per-screen banner URL — the screen's media when it is a picture the banner
   * field can hold: a PHOTO or a GIF (ANIMATION). `null` otherwise (no media,
   * or a video). Drives the canvas inspector's banner field.
   */
  readonly bannerUrl: string | null;
  /**
   * What the bot shows on this screen (`null` = text only): reiwa sends
   * `photo` with sendPhoto, `video` with sendVideo and `animation` (GIF) with
   * sendAnimation; `document` is shown as text. Lets the map tell a video
   * screen from one with no media.
   */
  readonly mediaKind: 'photo' | 'video' | 'animation' | 'document' | null;
  /** The screen's media URL, of whatever kind (`null` = none). */
  readonly mediaUrl: string | null;
}

export interface ReplyKeyboardMapNode extends BotMapBaseNode {
  readonly kind: 'reply-keyboard';
  readonly buttons: ReadonlyArray<{
    readonly id: string;
    readonly buttonId: string;
    readonly label: string;
    readonly visible: boolean;
    readonly actionType: string;
    readonly actionTarget: string | null;
  }>;
}

export interface NotificationMapNode extends BotMapBaseNode {
  readonly kind: 'notification';
  /** `NotificationTemplate.id` (CUID). Used by the SPA inspector to PATCH the row. */
  readonly templateId: string;
  readonly type: string;
  readonly category: NotificationCategory;
  readonly titleRu: string;
  readonly titleEn: string | null;
  readonly bodyRu: string;
  readonly bodyEn: string | null;
  /** Optional banner image delivered with the notification (`null` = none). */
  readonly bannerUrl: string | null;
  readonly buttons: ReadonlyArray<{
    readonly labelRu: string;
    readonly labelEn: string | null;
    readonly kind: 'webApp' | 'url' | 'callback';
    readonly target: string;
    readonly style: 'primary' | 'success' | 'danger' | 'default' | null;
    readonly row: number | null;
  }>;
  readonly isActive: boolean;
}

export interface MiniAppTerminalMapNode extends BotMapBaseNode {
  readonly kind: 'mini-app-terminal';
  readonly route: MiniAppRoute;
  readonly descriptionRu: string;
  readonly descriptionEn: string;
}

export type BotMapNode =
  | GraphScreenMapNode
  | ReplyKeyboardMapNode
  | NotificationMapNode
  | MiniAppTerminalMapNode;

export type EdgeDestination =
  | { readonly kind: 'screen'; readonly shortId: string }
  | { readonly kind: 'webApp'; readonly route: string }
  | { readonly kind: 'url'; readonly host: string; readonly safe: boolean }
  /** A page of the cabinet website — a main-menu link typed as a path, or with none (reiwa `addressOn`). */
  | { readonly kind: 'site'; readonly path: string }
  /**
   * The support chat. `fallbackScreen` names the screen the tap opens instead
   * when there is no public support @username — set while the panel cannot
   * tell whether there is one (its «Username поддержки» is empty and reiwa's
   * `.env` decides), as «Схема» captions it.
   */
  | { readonly kind: 'chat'; readonly fallbackScreen?: string }
  | { readonly kind: 'callback'; readonly id: string }
  | { readonly kind: 'back' }
  /** The well-known "main menu" callback (`menu:main`) → the reply keyboard. */
  | { readonly kind: 'mainMenu' };

/** A single button → destination edge synthesised by the composer. */
export interface BotMapEdge {
  readonly id: string;
  readonly source: string;
  readonly sourceLabel: string;
  readonly target: string;
  readonly destination: EdgeDestination;
  /** False when the destination is unresolvable (dangling / unsafe). */
  readonly valid: boolean;
  readonly reason?: string;
}

export interface BotMapPayload {
  readonly nodes: ReadonlyArray<BotMapNode>;
  readonly edges: ReadonlyArray<BotMapEdge>;
  /**
   * Every cabinet page a Mini App button can open — the whole catalog, where
   * the terminal nodes are only the pages some button already reaches. A
   * notification's «Mini App» button picks its screen from this list.
   */
  readonly miniAppScreens: ReadonlyArray<MiniAppTerminal>;
  readonly meta: {
    /** Status of the flow the map draws: the draft (the editable one), else the published one. */
    readonly flowStatus: 'DRAFT' | 'PUBLISHED' | 'NONE';
    /**
     * Status of the flow the bot actually serves (`getActive`: PUBLISHED →
     * DRAFT). The map draws the draft, so after the first publish this stays
     * `PUBLISHED` while `flowStatus` is `DRAFT` — until the operator publishes.
     */
    readonly deliveredFlowStatus: 'DRAFT' | 'PUBLISHED' | 'NONE';
    /** Draft version drawn, or `null` when no draft exists. */
    readonly draftVersion: number | null;
    /** Version the bot serves, or `null` when neither a published nor a draft flow exists. */
    readonly deliveredVersion: number | null;
    /** ISO timestamp of composition — used as a cheap freshness marker. */
    readonly composedAt: string;
  };
}
