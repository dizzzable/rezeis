import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsString,
  Length,
  Min,
  ValidateIf,
} from 'class-validator';

import {
  SECOND_PART_LABEL_MAX_LENGTH,
  SECOND_PART_SHOWN_IN_APP,
  type SecondPartShownInApp,
} from '../utils/plan-second-part.util';

const trim = ({ value }: { readonly value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class PlanSecondPartDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsString({ each: true })
  public internalSquads!: string[];

  @ValidateIf((_dto: object, value: unknown): boolean => value !== null)
  @IsInt()
  @Min(1)
  public trafficLimit!: number | null;

  @Transform(trim)
  @IsString()
  @Length(1, SECOND_PART_LABEL_MAX_LENGTH)
  public primaryLabel!: string;

  @Transform(trim)
  @IsString()
  @Length(1, SECOND_PART_LABEL_MAX_LENGTH)
  public serverLabel!: string;

  @IsIn(SECOND_PART_SHOWN_IN_APP as readonly string[])
  public shownInApp!: SecondPartShownInApp;
}
