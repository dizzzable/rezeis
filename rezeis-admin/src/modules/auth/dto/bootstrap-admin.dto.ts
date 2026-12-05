import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

import { loginPolicy } from '../utils/login-policy.util';
import { passwordPolicy } from '../utils/password-policy.util';

/**
 * Validates the initial DEV admin bootstrap payload.
 */
export class BootstrapAdminDto {
  @Transform(({ value }: { readonly value: unknown }): unknown =>
    typeof value === 'string' ? loginPolicy.sanitizeLogin(value) : value,
  )
  @IsString()
  @MinLength(loginPolicy.minLength)
  @MaxLength(loginPolicy.maxLength)
  @Matches(loginPolicy.pattern)
  public login!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  public email?: string;

  @IsString()
  @MinLength(passwordPolicy.minLength)
  @MaxLength(passwordPolicy.maxLength)
  public password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  public name?: string;
}
