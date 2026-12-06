import { Global, Module } from '@nestjs/common';

import { OutboundHttpModule } from '../../common/http/outbound-http.module';
import { AuthModule } from '../auth/auth.module';
import { AdminBlockedIdentitiesController } from './controllers/admin-blocked-identities.controller';
import { BlocklistSyncScheduler } from './blocklist-sync.scheduler';
import { BlockedIdentityService } from './services/blocked-identity.service';
import { BlocklistSyncService } from './services/blocklist-sync.service';
import { RemoteBlocklistClient } from './services/remote-blocklist.client';

/**
 * Identity blocklist module.
 *
 * `@Global()` for the same reason `BlockedIpsModule` is: the service is read by
 * enforcement points scattered across registration, sign-in and linking, and
 * threading an import through every one of those modules would make adding the
 * next enforcement point a wiring exercise rather than a one-line check.
 *
 * The remote sync lives here rather than in a module of its own because it
 * writes THIS table: the client that fetches, the service that reconciles and
 * the scheduler that pulls it all speak the same source string, and the one
 * place that string is written down is the one that owns the rows.
 */
@Global()
@Module({
  imports: [AuthModule, OutboundHttpModule],
  controllers: [AdminBlockedIdentitiesController],
  providers: [
    BlockedIdentityService,
    RemoteBlocklistClient,
    BlocklistSyncService,
    BlocklistSyncScheduler,
  ],
  exports: [BlockedIdentityService, BlocklistSyncService],
})
export class BlockedIdentitiesModule {}
