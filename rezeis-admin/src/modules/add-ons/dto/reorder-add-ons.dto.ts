import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsString, MaxLength } from 'class-validator';

/**
 * Bulk add-on reorder payload — the direct twin of `ReorderPlansDto`.
 *
 * `orderedIds` is the full list of add-on ids in the desired display order
 * (index 0 → shown first in the cabinet catalogue). The service writes each
 * row's `orderIndex` to its position in this array; ids that no longer exist
 * (a stale page, a row deleted meanwhile) take no slot, and rows left out keep
 * the index they had.
 */
export class ReorderAddOnsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  public orderedIds!: string[];
}
