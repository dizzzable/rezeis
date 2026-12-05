import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/** The two brightnesses the cabinet can render. */
export const THEME_MODES = ['light', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/**
 * User-facing payload for `PATCH /api/internal/user/theme-mode`.
 *
 * Identity works like `/language`: either the canonical reiwa_id (`userId`) or
 * a `telegramId`, plus the chosen brightness. The cabinet keeps its per-browser
 * copy too; this is what makes the choice follow the account to another device.
 */
export class InternalUpdateThemeModeDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  public readonly userId?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,19}$/, { message: 'telegramId must be a positive numeric string up to 19 digits' })
  public readonly telegramId?: string;

  @IsString()
  @IsIn(THEME_MODES)
  public readonly themeMode!: string;
}
