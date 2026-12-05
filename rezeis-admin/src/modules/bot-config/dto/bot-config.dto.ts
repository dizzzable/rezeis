import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { BotButtonAction, BotButtonStyle } from '@prisma/client';

const BUTTON_STYLES: ReadonlyArray<BotButtonStyle> = [
  BotButtonStyle.PRIMARY,
  BotButtonStyle.SUCCESS,
  BotButtonStyle.DANGER,
  BotButtonStyle.DEFAULT,
];

const BUTTON_ACTIONS: ReadonlyArray<BotButtonAction> = [
  BotButtonAction.CALLBACK,
  BotButtonAction.URL,
  BotButtonAction.WEBAPP,
  BotButtonAction.SCREEN,
  BotButtonAction.SUPPORT_URL,
];

/**
 * The frontend sends button styles in lower case (`primary`, `success`, …)
 * for friendliness. The DTO accepts either case and the controller upcases
 * before persisting.
 */
export class CreateBotButtonDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public readonly buttonId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  public readonly label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  public readonly style?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  public readonly iconCustomEmojiId?: string | null;

  @IsOptional()
  @IsBoolean()
  public readonly visible?: boolean;

  @IsOptional()
  @IsBoolean()
  public readonly onePerRow?: boolean;

  @IsOptional()
  @IsInt()
  public readonly orderIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  public readonly actionType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  public readonly actionTarget?: string | null;
}

export class UpdateBotButtonDto {
  /**
   * The callback data the bot sends. It is the button's identity to reiwa (the
   * bot sends `btn.id`, and a CALLBACK button's ID is the word it answers), so
   * a rename changes what old messages answer — the form warns, and the bot
   * answers an old ID «Меню обновилось». Optional: a rename only.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public readonly buttonId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  public readonly label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  public readonly style?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  public readonly iconCustomEmojiId?: string | null;

  @IsOptional()
  @IsBoolean()
  public readonly visible?: boolean;

  @IsOptional()
  @IsBoolean()
  public readonly onePerRow?: boolean;

  @IsOptional()
  @IsInt()
  public readonly orderIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  public readonly actionType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  public readonly actionTarget?: string | null;
}

export function parseBotButtonStyle(value: unknown): BotButtonStyle | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const normalised = value.toUpperCase();
  return BUTTON_STYLES.find((style) => style === normalised);
}

export function parseBotButtonAction(value: unknown): BotButtonAction | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const normalised = value.toUpperCase();
  return BUTTON_ACTIONS.find((action) => action === normalised);
}

/**
 * Body for `POST /admin/bot-config/buttons/reorder`. Frontend ships the
 * complete list of button ids in the desired display order; backend
 * normalises `orderIndex` to 0..N-1 in a single transaction.
 */
export class ReorderBotButtonsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(64)
  @IsString({ each: true })
  public readonly ids!: string[];
}

export class CreateBotEmojiDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public readonly key!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(16)
  public readonly unicode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  public readonly tgEmojiId?: string | null;
}

/**
 * The emoji slot's `key` is the `{{KEY}}` operators write in bot copy and the
 * bot's own render sites read: renaming it silently breaks every such
 * placeholder (and no editor ever offered it). The API used to accept it, so
 * this DTO did too — an unreachable rename. Create still takes the key; PATCH
 * no longer does, and a changed value is refused by the whitelist.
 */
export class UpdateBotEmojiDto {
  @IsOptional()
  @IsString()
  @MaxLength(16)
  public readonly unicode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  public readonly tgEmojiId?: string | null;
}

export class CreateBotTextDto {
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  public readonly key!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(8_000)
  public readonly value!: string;

  @IsOptional()
  @IsBoolean()
  public readonly visible?: boolean;

  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(8_000)
  public readonly valueEn?: string | null;
}

/**
 * Same rule as `UpdateBotEmojiDto`: a copy row's `key` is what the bot and the
 * editor look the text up by (`bot.welcome_message`, `<key>@en` …), and no
 * editor ever renamed it. Create keeps the key; PATCH no longer accepts one.
 */
export class UpdateBotTextDto {
  @IsOptional()
  @IsString()
  @MaxLength(8_000)
  public readonly value?: string;

  @IsOptional()
  @IsBoolean()
  public readonly visible?: boolean;

  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(8_000)
  public readonly valueEn?: string | null;
}
