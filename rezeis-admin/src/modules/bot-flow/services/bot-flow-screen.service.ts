import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BotButtonAction, BotFlowButton, BotFlowButtonAction, BotFlowButtonStyle, BotFlowMediaType, BotFlowParseMode, BotFlowScreen, BotFlowStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { readStoredButtons } from '../../notifications/utils/notification-template-locale.util';
import { assertButtonTarget } from '../../bot-map/services/button-target-refusal';

/**
 * Refuse a screen button's link or Mini App target the bot could not open —
 * the rule the main menu's are saved by, and the map draws red by
 * (`buttonTargetProblem`): a link on https or a page of the cabinet, a Mini App
 * on https or a page of the Mini App.
 *
 * Only the target this request writes. A button saved before with a target
 * the rule refuses still loads, still saves its caption, row or style, and may
 * be switched to another action — its target field in «Схема» says why it is
 * refused, and the target itself saves once it is fixed. Checking the stored
 * one on every write would lock the operator out of the very field that fixes
 * it: the field shows only for the button's current action.
 */
function assertScreenButtonTargets(input: {
  readonly url?: string | null;
  readonly webAppUrl?: string | null;
}): void {
  if (input.url !== undefined && input.url !== null) assertButtonTarget('screenUrl', input.url, 'url');
  if (input.webAppUrl !== undefined && input.webAppUrl !== null) {
    assertButtonTarget('screenWebApp', input.webAppUrl, 'webAppUrl');
  }
}

function generateShortId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 8; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

export interface CreateScreenInput {
  readonly flowId: string;
  readonly name?: string;
  readonly textRu?: string;
  readonly textEn?: string;
  readonly parseMode?: BotFlowParseMode;
  readonly mediaType?: BotFlowMediaType | null;
  readonly mediaFileId?: string | null;
  readonly mediaUrl?: string | null;
  readonly positionX?: number;
  readonly positionY?: number;
  readonly isRoot?: boolean;
}

export interface UpdateScreenInput {
  readonly name?: string;
  readonly textRu?: string;
  readonly textEn?: string;
  readonly parseMode?: BotFlowParseMode;
  readonly mediaType?: BotFlowMediaType | null;
  readonly mediaFileId?: string | null;
  readonly mediaUrl?: string | null;
  readonly positionX?: number;
  readonly positionY?: number;
  readonly isRoot?: boolean;
}

export interface CreateButtonInput {
  readonly screenId: string;
  readonly labelRu: string;
  readonly labelEn: string;
  readonly row?: number;
  readonly col?: number;
  readonly actionType: BotFlowButtonAction;
  readonly targetScreenId?: string | null;
  readonly url?: string | null;
  readonly webAppUrl?: string | null;
  readonly callbackAction?: string | null;
  readonly style?: BotFlowButtonStyle;
  readonly iconCustomEmojiId?: string | null;
}

export interface UpdateButtonInput {
  readonly labelRu?: string;
  readonly labelEn?: string;
  readonly row?: number;
  readonly col?: number;
  readonly actionType?: BotFlowButtonAction;
  readonly targetScreenId?: string | null;
  readonly url?: string | null;
  readonly webAppUrl?: string | null;
  readonly callbackAction?: string | null;
  readonly style?: BotFlowButtonStyle;
  readonly iconCustomEmojiId?: string | null;
}

type ScreenWithButtons = BotFlowScreen & { buttons: BotFlowButton[] };

/**
 * Who points at a screen, by the button that does it. Deleting a screen whose
 * `shortId` is still a target leaves those buttons pointing at nothing — the
 * bot answers «Меню обновилось» instead of the screen they name.
 */
export interface ScreenReferences {
  readonly screenId: string;
  readonly shortId: string;
  readonly name: string;
  /** Buttons of the screen's own flow that NAVIGATE to it. */
  readonly flowButtons: number;
  /** Main-menu «Экран бота» buttons whose target is its shortId. */
  readonly menuButtons: number;
  /** Notification callbacks (buttons) that answer with `screen:<shortId>` or the bare shortId. */
  readonly notificationButtons: number;
  readonly total: number;
}

interface DetectedMedia {
  readonly mediaType: BotFlowMediaType;
  readonly extension: string;
}

/**
 * Exactly what a screen banner may be saved as: `PHOTO` (PNG/JPEG/WEBP),
 * `ANIMATION` (GIF) and `VIDEO` (MP4/WEBM/AVI). `detectScreenMedia` writes no
 * other value, and the upload form accepts no other kind of file. The cabinet
 * renders each of the three (`screen-banner.ts`: sendPhoto / sendAnimation /
 * sendVideo), so the set the panel can save and the set the bot can draw are
 * the same. Pinned by `test/bot-flow-screen-media.spec.ts`.
 */
export const SCREEN_BANNER_MEDIA_TYPES: ReadonlyArray<BotFlowMediaType> = [
  BotFlowMediaType.PHOTO,
  BotFlowMediaType.ANIMATION,
  BotFlowMediaType.VIDEO,
];

@Injectable()
export class BotFlowScreenService {
  public constructor(private readonly prisma: PrismaService) {}

  /** Create a new screen in a draft flow. */
  public async createScreen(input: CreateScreenInput): Promise<ScreenWithButtons> {
    await this.assertFlowIsDraft(input.flowId);

    const shortId = generateShortId();
    return this.prisma.botFlowScreen.create({
      data: {
        flowId: input.flowId,
        shortId,
        name: input.name ?? 'New Screen',
        textRu: input.textRu ?? '',
        textEn: input.textEn ?? '',
        parseMode: input.parseMode ?? BotFlowParseMode.HTML,
        mediaType: input.mediaType ?? null,
        mediaFileId: input.mediaFileId ?? null,
        mediaUrl: input.mediaUrl ?? null,
        positionX: input.positionX ?? 0,
        positionY: input.positionY ?? 0,
        isRoot: input.isRoot ?? false,
      },
      include: { buttons: true },
    });
  }

  /** Update a screen's content or position. */
  public async updateScreen(screenId: string, input: UpdateScreenInput): Promise<ScreenWithButtons> {
    const screen = await this.prisma.botFlowScreen.findUnique({
      where: { id: screenId },
      select: { flowId: true },
    });
    if (!screen) throw new NotFoundException('Screen not found');
    await this.assertFlowIsDraft(screen.flowId);

    const data: Prisma.BotFlowScreenUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.textRu !== undefined) data.textRu = input.textRu;
    if (input.textEn !== undefined) data.textEn = input.textEn;
    if (input.parseMode !== undefined) data.parseMode = input.parseMode;
    if (input.mediaType !== undefined) data.mediaType = input.mediaType;
    if (input.mediaFileId !== undefined) data.mediaFileId = input.mediaFileId;
    if (input.mediaUrl !== undefined) data.mediaUrl = input.mediaUrl;
    if (input.positionX !== undefined) data.positionX = input.positionX;
    if (input.positionY !== undefined) data.positionY = input.positionY;
    if (input.isRoot !== undefined) data.isRoot = input.isRoot;

    return this.prisma.botFlowScreen.update({
      where: { id: screenId },
      data,
      include: { buttons: true },
    });
  }

  /** Batch-update screen positions (for drag-and-drop on canvas). */
  public async updatePositions(positions: Array<{ id: string; x: number; y: number }>): Promise<void> {
    if (positions.length === 0) return;

    // Verify all screens belong to the same draft flow
    const first = await this.prisma.botFlowScreen.findUnique({
      where: { id: positions[0].id },
      select: { flowId: true },
    });
    if (!first) throw new NotFoundException('Screen not found');
    await this.assertFlowIsDraft(first.flowId);

    await this.prisma.$transaction(
      positions.map((pos) =>
        this.prisma.botFlowScreen.update({
          where: { id: pos.id },
          data: { positionX: pos.x, positionY: pos.y },
        }),
      ),
    );
  }

  /**
   * Who points at this screen, before it is deleted. The database has no
   * foreign key on `BotFlowButton.targetScreenId` (a shortId string), so
   * nothing stopped a delete from leaving every button that names the screen
   * dangling — the bot answers those «Меню обновилось».
   */
  public async referencesOf(screenId: string): Promise<ScreenReferences> {
    const screen = await this.prisma.botFlowScreen.findUnique({
      where: { id: screenId },
      select: { id: true, shortId: true, name: true, flowId: true },
    });
    if (!screen) throw new NotFoundException('Screen not found');

    const [flowButtons, menuButtons, templates] = await Promise.all([
      this.prisma.botFlowButton.count({
        where: {
          actionType: BotFlowButtonAction.NAVIGATE,
          targetScreenId: screen.shortId,
          screen: { flowId: screen.flowId },
        },
      }),
      this.prisma.botButton.count({
        where: { actionType: BotButtonAction.SCREEN, actionTarget: screen.shortId },
      }),
      this.prisma.notificationTemplate.findMany({ select: { buttons: true } }),
    ]);
    const notificationButtons = templates.reduce((count, template) => {
      const stored = readStoredButtons(template.buttons);
      return (
        count +
        (stored.some(
          (button) =>
            button.kind === 'callback' &&
            (button.target === screen.shortId || button.target === `screen:${screen.shortId}`),
        )
          ? 1
          : 0)
      );
    }, 0);

    return {
      screenId: screen.id,
      shortId: screen.shortId,
      name: screen.name,
      flowButtons,
      menuButtons,
      notificationButtons,
      total: flowButtons + menuButtons + notificationButtons,
    };
  }

  /**
   * Delete a screen and all its buttons. Refuses while a button still points
   * at it (`force` skips the check — the operator saw the references and said
   * to delete anyway); the alternative was a silent dangling target.
   */
  public async deleteScreen(screenId: string, options: { readonly force?: boolean } = {}): Promise<void> {
    const screen = await this.prisma.botFlowScreen.findUnique({
      where: { id: screenId },
      select: { flowId: true },
    });
    if (!screen) throw new NotFoundException('Screen not found');
    await this.assertFlowIsDraft(screen.flowId);
    if (options.force !== true) {
      const references = await this.referencesOf(screenId);
      if (references.total > 0) {
        throw new ConflictException(
          `Экран используется: кнопок графа — ${references.flowButtons}, кнопок главного меню — ${references.menuButtons}, кнопок уведомлений — ${references.notificationButtons}. ` +
            'После удаления эти кнопки будут вести в никуда. Удалите их, переведите на другой экран или подтвердите удаление (force).',
        );
      }
    }
    await this.prisma.botFlowScreen.delete({ where: { id: screenId } });
  }

  // ── Buttons ─────────────────────────────────────────────────────────────────

  /** Add a button to a screen. */
  public async createButton(input: CreateButtonInput): Promise<BotFlowButton> {
    assertScreenButtonTargets(input);
    const screen = await this.prisma.botFlowScreen.findUnique({
      where: { id: input.screenId },
      select: { flowId: true },
    });
    if (!screen) throw new NotFoundException('Screen not found');
    await this.assertFlowIsDraft(screen.flowId);

    return this.prisma.botFlowButton.create({
      data: {
        screenId: input.screenId,
        labelRu: input.labelRu,
        labelEn: input.labelEn,
        row: input.row ?? 0,
        col: input.col ?? 0,
        actionType: input.actionType,
        targetScreenId: input.targetScreenId ?? null,
        url: input.url ?? null,
        webAppUrl: input.webAppUrl ?? null,
        callbackAction: input.callbackAction ?? null,
        style: input.style ?? BotFlowButtonStyle.DEFAULT,
        iconCustomEmojiId: input.iconCustomEmojiId ?? null,
      },
    });
  }

  /** Update a button. */
  public async updateButton(buttonId: string, input: UpdateButtonInput): Promise<BotFlowButton> {
    assertScreenButtonTargets(input);
    const button = await this.prisma.botFlowButton.findUnique({
      where: { id: buttonId },
      include: { screen: { select: { flowId: true } } },
    });
    if (!button) throw new NotFoundException('Button not found');
    await this.assertFlowIsDraft(button.screen.flowId);

    const data: Prisma.BotFlowButtonUpdateInput = {};
    if (input.labelRu !== undefined) data.labelRu = input.labelRu;
    if (input.labelEn !== undefined) data.labelEn = input.labelEn;
    if (input.row !== undefined) data.row = input.row;
    if (input.col !== undefined) data.col = input.col;
    if (input.actionType !== undefined) data.actionType = input.actionType;
    if (input.targetScreenId !== undefined) data.targetScreenId = input.targetScreenId;
    if (input.url !== undefined) data.url = input.url;
    if (input.webAppUrl !== undefined) data.webAppUrl = input.webAppUrl;
    if (input.callbackAction !== undefined) data.callbackAction = input.callbackAction;
    if (input.style !== undefined) data.style = input.style;
    if (input.iconCustomEmojiId !== undefined) data.iconCustomEmojiId = input.iconCustomEmojiId;

    return this.prisma.botFlowButton.update({ where: { id: buttonId }, data });
  }

  /** Delete a button. */
  public async deleteButton(buttonId: string): Promise<void> {
    const button = await this.prisma.botFlowButton.findUnique({
      where: { id: buttonId },
      include: { screen: { select: { flowId: true } } },
    });
    if (!button) throw new NotFoundException('Button not found');
    await this.assertFlowIsDraft(button.screen.flowId);
    await this.prisma.botFlowButton.delete({ where: { id: buttonId } });
  }

  // ── Media ────────────────────────────────────────────────────────────────────

  /** Upload media file for a screen and update its mediaUrl/mediaType. */
  public async uploadMedia(screenId: string, file: Express.Multer.File): Promise<BotFlowScreen & { buttons: BotFlowButton[] }> {
    const screen = await this.prisma.botFlowScreen.findUnique({
      where: { id: screenId },
      select: { flowId: true },
    });
    if (!screen) throw new NotFoundException('Screen not found');
    await this.assertFlowIsDraft(screen.flowId);

    const detected = detectScreenMedia(file.buffer);
    if (!detected) {
      throw new BadRequestException('Unsupported or invalid media content');
    }

    // Save file to disk
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const uploadDir = path.resolve(process.cwd(), 'data', 'uploads', 'bot-flow');
    await fs.mkdir(uploadDir, { recursive: true });

    const filename = `${screenId}-${Date.now()}${detected.extension}`;
    const filePath = path.join(uploadDir, filename);
    await fs.writeFile(filePath, file.buffer);

    const mediaUrl = `/uploads/bot-flow/${filename}`;

    return this.prisma.botFlowScreen.update({
      where: { id: screenId },
      data: { mediaType: detected.mediaType, mediaUrl },
      include: { buttons: true },
    });
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private async assertFlowIsDraft(flowId: string): Promise<void> {
    const flow = await this.prisma.botFlow.findUnique({
      where: { id: flowId },
      select: { status: true },
    });
    if (!flow) throw new NotFoundException('Flow not found');
    if (flow.status !== BotFlowStatus.DRAFT) {
      throw new BadRequestException('Can only edit draft flows');
    }
  }
}

export function detectScreenMedia(buffer: Buffer): DetectedMedia | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mediaType: BotFlowMediaType.PHOTO, extension: '.png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mediaType: BotFlowMediaType.PHOTO, extension: '.jpg' };
  }
  const header = buffer.subarray(0, 12).toString('ascii');
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return { mediaType: BotFlowMediaType.ANIMATION, extension: '.gif' };
  }
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') {
    return { mediaType: BotFlowMediaType.PHOTO, extension: '.webp' };
  }
  if (buffer.length >= 12 && header.slice(4, 8) === 'ftyp') {
    return { mediaType: BotFlowMediaType.VIDEO, extension: '.mp4' };
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
    return { mediaType: BotFlowMediaType.VIDEO, extension: '.webm' };
  }
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'AVI ') {
    return { mediaType: BotFlowMediaType.VIDEO, extension: '.avi' };
  }
  return null;
}
