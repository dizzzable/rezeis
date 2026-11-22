import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { readPlanSecondPart } from '../../plans/utils/plan-second-part.util';
import { mergeSubscriptionHeaders, mergeSubscriptionLists } from '../utils/merge-subscription-lists.util';

const RELAYED_HEADERS = [
  'content-type',
  'content-disposition',
  'subscription-userinfo',
  'profile-title',
  'profile-update-interval',
  'profile-web-page-url',
  'support-url',
  'announce',
  'routing',
] as const;

const PART_TIMEOUT_MS = 10_000;

export interface MergedSubscriptionAnswer {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

@Injectable()
export class MergedSubscriptionService {
  public constructor(private readonly prismaService: PrismaService) {}

  public async read(token: string, userAgent: string | null): Promise<MergedSubscriptionAnswer> {
    const row = await this.prismaService.subscription.findUnique({
      where: { mergedLinkToken: token },
      select: { status: true, configUrl: true, secondConfigUrl: true, secondPart: true },
    });
    if (row === null || row.status === SubscriptionStatus.DELETED || row.configUrl === null) {
      throw new NotFoundException('Unknown subscription link');
    }
    const primary = await fetchPart(row.configUrl, userAgent).catch((error: unknown) => {
      throw new ServiceUnavailableException(
        `The subscription could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    const part = readPlanSecondPart(row.secondPart);
    if (part === null || row.secondConfigUrl === null) return primary;
    const secondary = await fetchPart(row.secondConfigUrl, userAgent).catch(() => null);
    if (secondary === null) return primary;
    const body = mergeSubscriptionLists({
      primary: primary.body,
      secondary: secondary.body,
      secondaryLabel: part.serverLabel,
    });
    if (body === null) return primary;
    return {
      body,
      headers: mergeSubscriptionHeaders({
        primary: primary.headers,
        secondary: secondary.headers,
        shownInApp: part.shownInApp,
      }),
    };
  }
}

async function fetchPart(url: string, userAgent: string | null): Promise<MergedSubscriptionAnswer> {
  const response = await fetch(url, {
    headers: userAgent === null || userAgent === '' ? {} : { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(PART_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const headers: Record<string, string> = {};
  for (const name of RELAYED_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return { body: await response.text(), headers };
}
