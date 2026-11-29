import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { readPlanSecondPart } from '../../plans/utils/plan-second-part.util';
import { mergeSubscriptionBodies } from '../utils/merge-subscription-bodies.util';
import { mergeSubscriptionHeaders } from '../utils/merge-subscription-lists.util';
import { readSubscriptionClientHeaders, type SubscriptionClientHeaders } from '../utils/subscription-client-headers.util';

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

  /**
   * `clientHeaders` is what the customer's app said about itself (its
   * User-Agent, its HWID and device). Both profiles are asked with all of it:
   * Remnawave picks the format by the User-Agent and counts the device by the
   * rest, and each profile keeps its own list of devices.
   */
  public async read(token: string, clientHeaders: SubscriptionClientHeaders = {}): Promise<MergedSubscriptionAnswer> {
    const row = await this.prismaService.subscription.findUnique({
      where: { mergedLinkToken: token },
      select: { status: true, configUrl: true, secondConfigUrl: true, secondPart: true },
    });
    if (row === null || row.status === SubscriptionStatus.DELETED || row.configUrl === null) {
      throw new NotFoundException('Unknown subscription link');
    }
    const primary = await fetchPart(row.configUrl, clientHeaders).catch((error: unknown) => {
      throw new ServiceUnavailableException(
        `The subscription could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    const part = readPlanSecondPart(row.secondPart);
    if (part === null || row.secondConfigUrl === null) return primary;
    const secondary = await fetchPart(row.secondConfigUrl, clientHeaders).catch(() => null);
    if (secondary === null) return primary;
    // A list of links, a Clash config, a sing-box config or an Xray JSON
    // subscription - whichever the app was answered with. `null` is "these two
    // cannot be one": different formats, an answer that is not a subscription,
    // a body too large to parse. The first part alone is still a subscription.
    const body = mergeSubscriptionBodies({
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

async function fetchPart(url: string, clientHeaders: SubscriptionClientHeaders): Promise<MergedSubscriptionAnswer> {
  const response = await fetch(url, {
    // Filtered here as well as in the controller: what leaves for Remnawave is
    // the allow-list whoever the caller is.
    headers: { ...readSubscriptionClientHeaders(clientHeaders) },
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
