import { IsString, MaxLength, MinLength } from 'class-validator';

import { passwordPolicy } from '../utils/password-policy.util';

/**
 * Body for `POST /admin/auth/password`. Used by the standard "change my
 * password" flow inside the panel and by the force-password-change screen
 * shown when `mustChangePassword=true` on the authenticated admin.
 */
export class ChangeAdminPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  public currentPassword!: string;

  /**
   * New password. The length is checked here and the full policy
   * (`password-policy.util.ts`: dictionary, login/email repetition) is applied
   * by `AdminAuthService.changePassword`.
   */
  @IsString()
  @MinLength(passwordPolicy.minLength, {
    message: `Password must be at least ${passwordPolicy.minLength} characters`,
  })
  @MaxLength(passwordPolicy.maxLength)
  public newPassword!: string;
}
