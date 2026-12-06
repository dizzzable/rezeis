import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { ReiwaPublicLinksModule } from '../advertising/reiwa-public-links.module';
import { AuthModule } from '../auth/auth.module';
import { ConnectAudienceModule } from '../connect-audience/connect-audience.module';
import { CustomEmojiModule } from '../custom-emoji/custom-emoji.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReiwaRelayModule } from '../notifications/reiwa-relay.module';
import { SettingsModule } from '../settings/settings.module';
import { BROADCAST_DELIVERY_QUEUE } from './broadcast.constants';
import { BroadcastProcessor } from './broadcast.processor';
import { AdminBroadcastController } from './controllers/admin-broadcast.controller';
import { PublicBroadcastController } from './controllers/public-broadcast.controller';
import { BroadcastDeliveryService } from './services/broadcast-delivery.service';
import { BroadcastMediaUploadService } from './services/broadcast-media-upload.service';
import { BroadcastQueueService } from './services/broadcast-queue.service';
import { BroadcastReconcilerService } from './services/broadcast-reconciler.service';
import { BroadcastService } from './services/broadcast.service';

@Module({
  imports: [
    AuthModule,
    ConfigModule,
    NotificationsModule,
    // The operator-channel copy of a broadcast is a durable relay event, so
    // `BroadcastDeliveryService` needs the queue producer. `NotificationsModule`
    // imports `ReiwaRelayModule` but does not re-export it, and a provider is
    // resolved by the module that declares it — importing it here is what makes
    // the injection resolvable at boot rather than at `tsc` time only.
    ReiwaRelayModule,
    SettingsModule,
    CustomEmojiModule,
    // «Подключение VPN»: `BroadcastService` resolves its people for the preview
    // and for staging, and writes the once-marker when a broadcast is staged.
    ConnectAudienceModule,
    // The cabinet's address, for the absolute links in a broadcast letter (C3).
    ReiwaPublicLinksModule,
    BullModule.registerQueue({ name: BROADCAST_DELIVERY_QUEUE }),
  ],
  controllers: [AdminBroadcastController, PublicBroadcastController],
  providers: [
    BroadcastService,
    BroadcastDeliveryService,
    BroadcastMediaUploadService,
    BroadcastQueueService,
    BroadcastProcessor,
    BroadcastReconcilerService,
  ],
  exports: [BroadcastService, BroadcastDeliveryService, BroadcastQueueService],
})
export class BroadcastModule {}
