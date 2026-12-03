import { Module } from '@nestjs/common';

import { SettingsModule } from '../settings/settings.module';
import { AutopayGraceService } from './autopay-grace.service';

/**
 * «Отсрочка отключения при автоплатеже» (`autopay-grace.util.ts`). Imported by
 * `ProfileSyncModule`, whose pushes ask it for every profile's `expireAt`;
 * it imports nothing of profile sync itself, so the two do not form a cycle.
 */
@Module({
  imports: [SettingsModule],
  providers: [AutopayGraceService],
  exports: [AutopayGraceService],
})
export class AutopayGraceModule {}
