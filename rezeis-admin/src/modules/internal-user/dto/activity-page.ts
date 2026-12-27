import { ValidateBy } from 'class-validator';

export const MAX_ACTIVITY_CURSOR_PAGE = 999_999;

/** Only the old random-access route has an OFFSET. With a cursor the page is a label. */
export function ActivityPageLimit(maxOffsetPage: number): PropertyDecorator {
  return ValidateBy({
    name: 'activityPageLimit',
    validator: {
      validate(page: unknown, args) {
        const cursor = args?.object && 'cursor' in args.object && args.object.cursor;
        return typeof page === 'number' && page <= (cursor ? MAX_ACTIVITY_CURSOR_PAGE : maxOffsetPage);
      },
      defaultMessage: () => 'Page exceeds the history limit',
    },
  });
}
