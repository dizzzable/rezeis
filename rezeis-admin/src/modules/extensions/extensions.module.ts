import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { AdminExtensionsController, ExtensionPreviewGuard } from './admin-extensions.controller';
import { ExtensionRegistryService } from './extension-registry.service';
import { InternalExtensionsController } from './internal-extensions.controller';

@Module({
  imports: [AuthModule],
  controllers: [AdminExtensionsController, InternalExtensionsController],
  exports: [ExtensionRegistryService],
  providers: [ExtensionPreviewGuard, ExtensionRegistryService],
})
export class ExtensionsModule {}
