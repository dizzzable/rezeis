import { Controller, Get, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';

import { Public } from '../../../common/decorators/public.decorator';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { verifyBroadcastUnsubscribeToken } from '../utils/broadcast-unsubscribe-token.util';

/**
 * «Отписаться от рассылок» — the page a broadcast letter's link opens.
 *
 * ── Why this lives on the panel and needs no login ────────────────────────
 *
 * The letter is read in a mailbox, by somebody who may never have opened the
 * cabinet and has no session here. The only credential they hold is the link
 * itself, so the link is the credential: a signed token over the user id
 * (`broadcast-unsubscribe-token.util.ts`), verified inline. It is not behind
 * `AdminJwtAuthGuard`, and it does not touch anything an admin may do — it
 * turns broadcast mail off for exactly one user and nothing else.
 *
 * ── Why GET *and* POST ────────────────────────────────────────────────────
 *
 * GET is the human path: the reader clicks the link in the body. POST is the
 * one mailbox providers use for their own one-click control, which is only
 * offered to the reader when the message declared
 * `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (see the headers
 * `BroadcastDeliveryService` sends). Both do the same thing, and both are
 * idempotent: pressing the link twice is not an error.
 */
@ApiTags('public/broadcast')
@Public()
@Controller('broadcast')
export class PublicBroadcastController {
  public constructor(private readonly prismaService: PrismaService) {}

  @Get('unsubscribe')
  @ApiOperation({ summary: 'Unsubscribe one recipient from operator broadcasts (signed link)' })
  public async unsubscribeByLink(
    @Query('token') token: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.apply(token, res);
  }

  @Post('unsubscribe')
  @ApiOperation({ summary: 'One-click unsubscribe declared by List-Unsubscribe-Post' })
  public async unsubscribeOneClick(
    @Query('token') token: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.apply(token, res);
  }

  private async apply(token: string | undefined, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const secret = process.env.REZEIS_CRYPT_KEY ?? '';
    const userId =
      typeof token === 'string' ? verifyBroadcastUnsubscribeToken(token, secret) : null;
    if (userId === null) {
      this.respond(
        res,
        400,
        'Ссылка недействительна',
        'Invalid link',
        'Эта ссылка не подходит: возможно, она скопирована не целиком.',
        'This link does not work: it may have been copied incompletely.',
      );
      return;
    }

    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { notificationPrefs: true },
    });
    if (user === null) {
      this.respond(
        res,
        404,
        'Получатель не найден',
        'Recipient not found',
        'Аккаунт, к которому относится эта ссылка, больше не существует.',
        'The account this link belongs to no longer exists.',
      );
      return;
    }

    // MERGED, never replaced. `notificationPrefs` holds every other switch the
    // customer set in the cabinet, and writing a fresh object here would reset
    // all of them — the exact failure mode the cabinet's own write documents.
    const stored =
      user.notificationPrefs !== null &&
      typeof user.notificationPrefs === 'object' &&
      !Array.isArray(user.notificationPrefs)
        ? (user.notificationPrefs as Record<string, unknown>)
        : {};
    await this.prismaService.user.update({
      where: { id: userId },
      data: { notificationPrefs: { ...stored, broadcast: false } },
    });

    this.respond(
      res,
      200,
      'Вы отписаны от рассылок',
      'Unsubscribed from broadcasts',
      'Письма о новостях и акциях больше не будут приходить. Важные уведомления о подписке продолжат приходить.',
      'You will no longer receive news and promotion emails. Important subscription notices will keep coming.',
    );
  }

  private respond(
    res: Response,
    status: number,
    titleRu: string,
    titleEn: string,
    bodyRu: string,
    bodyEn: string,
  ): void {
    // A plain page on purpose: no operator branding, no scripts, nothing that
    // can go stale — it is read once, from a mailbox, often on a phone.
    const html = `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${titleRu} · ${titleEn}</title>
</head>
<body style="margin:0;padding:32px 16px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1f2937;">
  <div style="max-width:540px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
    <h1 style="margin:0 0 12px 0;font-size:20px;">${titleRu}</h1>
    <p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;">${bodyRu}</p>
    <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;">
    <h2 style="margin:0 0 12px 0;font-size:16px;">${titleEn}</h2>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#4b5563;">${bodyEn}</p>
  </div>
</body>
</html>`;
    res.status(status).type('html').send(html);
  }
}
