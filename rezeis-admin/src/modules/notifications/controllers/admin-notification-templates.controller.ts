import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { NotificationTemplate } from '@prisma/client';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  CreateNotificationTemplateDto,
  PreviewNotificationTemplateDto,
  SendNotificationTemplateTestDto,
  UpdateNotificationTemplateDto,
} from '../dto/notification-template.dto';
import { NotificationTemplatesService } from '../services/notification-templates.service';
import { isNeverSentTemplateType } from '../catalog/never-sent-template-types';
import { isSubscriberMailableType } from '../utils/notification-toggle.util';
import {
  type TemplatePreviewDraft,
  type TemplatePreviewResult,
  UserNotificationsService,
} from '../services/user-notifications.service';

/**
 * AdminNotificationTemplatesController
 * ────────────────────────────────────
 * CRUD over the editable notification template catalog. The frontend
 * consumes this from `web/src/features/notifications/notifications-page.tsx`.
 *
 * The "seed" action upserts every catalog template that is not yet present
 * in the DB — operator edits survive subsequent seeds.
 */
@ApiTags('admin/notifications')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('notifications', 'view')
@Controller('admin/notifications/templates')
export class AdminNotificationTemplatesController {
  public constructor(
    private readonly notificationTemplatesService: NotificationTemplatesService,
    private readonly userNotifications: UserNotificationsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List all notification templates' })
  public async list(): Promise<readonly NotificationTemplateListItem[]> {
    const templates = await this.notificationTemplatesService.listAll();
    // Two facts the list could not show (B4, B35): whether anything ever
    // sends this type, and whether it may also go to the customer's inbox —
    // the same closed list the email leg reads (`isSubscriberMailableType`).
    return templates.map((template) => ({
      ...template,
      neverSent: isNeverSentTemplateType(template.type),
      mailable: isSubscriberMailableType(template.type),
    }));
  }

  @Post()
  @RequirePermission('notifications', 'edit')
  @ApiOperation({ summary: 'Create a new template' })
  public create(@Body() body: CreateNotificationTemplateDto): Promise<NotificationTemplate> {
    return this.notificationTemplatesService.upsert({
      type: body.type,
      title: body.title,
      body: body.body,
      titleEn: body.titleEn,
      bodyEn: body.bodyEn,
      buttons: body.buttons,
      bannerUrl: body.bannerUrl,
      isActive: body.isActive ?? true,
    });
  }

  @Post('seed')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('notifications', 'edit')
  @ApiOperation({ summary: 'Insert any default templates that are not present yet' })
  public seed(): Promise<{ readonly created: number; readonly skipped: number }> {
    return this.notificationTemplatesService.seedDefaults({ emitEvent: true });
  }

  // ── PREVIEW / «ОТПРАВИТЬ СЕБЕ» (D2) ────────────────────────────────────

  @Post(':id/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Render a template with sample values (the editor text may be unsaved)' })
  public preview(
    @Param('id') id: string,
    @Body() body: PreviewNotificationTemplateDto,
  ): Promise<TemplatePreviewResult> {
    return this.userNotifications.previewTemplate(id, body.locale ?? 'ru', draftOf(body));
  }

  @Post(':id/send-test')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('notifications', 'edit')
  @ApiOperation({ summary: 'Send the sample-rendered template to a Telegram id (or the bot developer)' })
  public sendTest(
    @Param('id') id: string,
    @Body() body: SendNotificationTemplateTestDto,
  ): Promise<{ readonly ok: boolean; readonly reason?: string; readonly addressed: boolean }> {
    return this.userNotifications.sendTemplateTest(id, {
      ...(body.telegramId !== undefined ? { telegramId: body.telegramId } : {}),
      locale: body.locale ?? 'ru',
      draft: draftOf(body),
    });
  }

  @Post(':id/restore-default')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('notifications', 'edit')
  @ApiOperation({ summary: 'Rewrite one template back to the shipped default' })
  public restoreDefault(@Param('id') id: string): Promise<NotificationTemplate> {
    return this.notificationTemplatesService.restoreDefault(id);
  }

  @Patch(':id')
  @RequirePermission('notifications', 'edit')
  @ApiOperation({ summary: 'Update an existing template' })
  public update(
    @Param('id') id: string,
    @Body() body: UpdateNotificationTemplateDto,
  ): Promise<NotificationTemplate> {
    return this.notificationTemplatesService.update({
      id,
      title: body.title,
      body: body.body,
      titleEn: body.titleEn,
      bodyEn: body.bodyEn,
      buttons: body.buttons,
      bannerUrl: body.bannerUrl,
      isActive: body.isActive,
    });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('notifications', 'edit')
  @ApiOperation({ summary: 'Delete a template' })
  public async delete(@Param('id') id: string): Promise<void> {
    await this.notificationTemplatesService.delete(id);
  }
}

/** The editor's unsaved text, only the keys it sent. */
function draftOf(body: PreviewNotificationTemplateDto): TemplatePreviewDraft {
  return {
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.body !== undefined ? { body: body.body } : {}),
    ...(body.titleEn !== undefined ? { titleEn: body.titleEn } : {}),
    ...(body.bodyEn !== undefined ? { bodyEn: body.bodyEn } : {}),
  };
}

/** A template row as the list returns it (B4, B35). */
export type NotificationTemplateListItem = NotificationTemplate & {
  /** No code path sends this type: editing it changes nothing a customer sees. */
  readonly neverSent: boolean;
  /** Also mailed to a customer with a verified address when the operator's mail switch is on. */
  readonly mailable: boolean;
};
