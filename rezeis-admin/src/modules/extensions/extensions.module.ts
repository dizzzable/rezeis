import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { AdminExtensionsController, ExtensionPreviewGuard } from './admin-extensions.controller';
import { ExtensionRegistryService } from './extension-registry.service';

@Module({
  imports: [AuthModule],
  controllers: [AdminExtensionsController],
  providers: [ExtensionPreviewGuard, ExtensionRegistryService],
})
export class ExtensionsModule {}
