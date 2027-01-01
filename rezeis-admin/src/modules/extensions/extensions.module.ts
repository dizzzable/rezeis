import { Injectable, Module, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CABINET_CAPABILITY } from '../reiwa-peers/cabinet-capabilities';
import { ReiwaPeerRegistry } from '../reiwa-peers/reiwa-peer-registry.service';
import { readReiwaDeclaration, type HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import { HotRegistry, isHot } from './hot-registry';
import { HotController } from './hot.controller';

import { AdminPlatform50Controller } from './admin-platform50.controller';
import { AdminTournament90Controller } from './admin-tournament90.controller';
import { AdminEvents90Controller } from './admin-events90.controller';
import { AdminJobs70Controller } from './admin-jobs70.controller';
import { Jobs70Service } from './jobs70.service';
import { PlatformJobs50 } from './platform-jobs50.service';
import { AdminGame35Controller } from './admin-game35.controller';
import { InternalGame35Controller } from './internal-game35.controller';
import { Game35Service } from './game35.service';
import { Events35Service } from './events35.service';
import { AuthModule } from '../auth/auth.module';
import { AdminExtensionsController, ExtensionPreviewGuard } from './admin-extensions.controller';
import { grantsSchema } from './extension-package';
import { ExtensionRegistryService } from './extension-registry.service';
import { InternalExtensionsController } from './internal-extensions.controller';

// An installation can outlive a paired build. Unsupported grants must not
// break the strict response schema of every other extension on a clean host.
// Never rewrite the stored grants or present a partial set for reactivation.
@Injectable()
export class CompatibleExtensionRegistry extends ExtensionRegistryService {
  constructor(private readonly store: PrismaService, config: ConfigService,
    private readonly surfaces: ReiwaPeerRegistry, private readonly hot: HotRegistry) {
    super(store, config, surfaces);
  }

  private async reserved(id: string) {
    const row = await this.store.extensionInstallation.findUnique({ where: { id }, select: { extensionId: true } });
    return !!row && isHot(row);
  }

  override async command(...args: Parameters<ExtensionRegistryService['command']>) {
    if (await this.reserved(args[1])) throw new NotFoundException();
    return super.command(...args);
  }

  override async dashboard() {
    const cards = await super.dashboard();
    if (this.hot.available()) cards.push(...await this.hot.cards('admin.dashboard', 4 - cards.length));
    return cards;
  }

  override async profile(headers: HeaderBag) {
    const cards = await super.profile(headers);
    const caller = readReiwaDeclaration(headers);
    if (!this.hot.available() || caller?.surface !== 'api' ||
        !caller.capabilities.includes(CABINET_CAPABILITY.extensionCards) ||
        !caller.capabilities.includes(CABINET_CAPABILITY.extensionCompute)) return cards;
    const support = await this.surfaces.surfaceStatus('api');
    if (support.state === 'live' && support.view.can(CABINET_CAPABILITY.extensionCompute) &&
        support.view.can(CABINET_CAPABILITY.extensionCards)) {
      cards.push(...await this.hot.cards('cabinet.profile', 4 - cards.length));
    }
    return cards;
  }

  override async calculate(id: string, body: unknown, mode: 'preview' | 'profile' | 'dashboard') {
    if (this.hot.available() && await this.reserved(id)) {
      return mode === 'preview' ? null : this.hot.calculate(id, body, mode);
    }
    return super.calculate(id, body, mode);
  }

  override async list() {
    return (await super.list()).filter(row => !isHot(row) && grantsSchema.safeParse(row.grants).success);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [AdminTournament90Controller, AdminEvents90Controller, AdminJobs70Controller, AdminPlatform50Controller, AdminGame35Controller, InternalGame35Controller, AdminExtensionsController, InternalExtensionsController, HotController],
  exports: [ExtensionRegistryService],
  providers: [Jobs70Service, PlatformJobs50, Game35Service, Events35Service, ExtensionPreviewGuard,
    { provide: HotRegistry, inject: [PrismaService], useFactory: (db: PrismaService) => new HotRegistry(db) },
    { provide: ExtensionRegistryService, useClass: CompatibleExtensionRegistry }],
})
export class ExtensionsModule {}
