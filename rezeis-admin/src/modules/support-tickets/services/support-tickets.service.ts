import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { UserRealtimeService } from '../../realtime/services/user-realtime.service';
import { Prisma, SupportTicketStatus } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { isAiMessageMetadata } from '../utils/ai-message.util';

interface ListTicketsQuery {
  readonly userId?: string;
  readonly userTelegramId?: bigint;
  readonly status?: SupportTicketStatus;
  readonly channel?: 'CABINET' | 'GUEST';
  /** When true, return CLOSED (archived) conversations; otherwise active only. */
  readonly archived?: boolean;
  /**
   * When true, return tickets of ALL statuses (active + closed) for the scope.
   * Used by the cabinet so a user can still open and read their closed
   * (archived) conversations. Ignored when `archived`/`status` narrow the set.
   */
  readonly allStatuses?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

interface CreateTicketInput {
  readonly userId: string;
  readonly subject: string;
}

interface CreateGuestTicketInput {
  readonly guestId: string;
  readonly subject: string;
}

interface CreateByAdminInput {
  readonly userId: string;
  readonly subject: string;
  readonly content: string;
  readonly adminId: string;
}

interface AddMessageInput {
  readonly ticketId: string;
  readonly authorType: 'USER' | 'ADMIN' | 'SYSTEM';
  readonly authorId: string | null;
  readonly content: string;
  readonly metadata?: Prisma.InputJsonValue;
}

/**
 * The status a ticket lands in after a message from `authorType`.
 *
 * Returns the CURRENT status when nothing transitions — the caller writes it
 * back either way, to move `updatedAt`. CLOSED never moves on a message: a
 * closed thread is reopened explicitly, through the reopen route.
 */
function nextTicketStatus(
  current: SupportTicketStatus,
  authorType: AddMessageInput['authorType'],
): SupportTicketStatus {
  if (authorType === 'ADMIN' && current === SupportTicketStatus.OPEN) {
    return SupportTicketStatus.WAITING_REPLY;
  }
  if (authorType === 'USER' && current === SupportTicketStatus.WAITING_REPLY) {
    return SupportTicketStatus.OPEN;
  }
  return current;
}

/**
 * An operator acting on the thread: their own reply (ADMIN without the
 * assistant's mark), or a SYSTEM line they caused — a document request names
 * the operator who asked in `authorId`.
 */
function isOperatorMessage(input: AddMessageInput): boolean {
  if (input.authorType === 'ADMIN') return !isAiMessageMetadata(input.metadata);
  return input.authorType === 'SYSTEM' && input.authorId !== null;
}

interface CreateDocumentRequestInput {
  readonly ticketId: string;
  readonly requestedBy: string;
  readonly kind: 'PAYMENT_PROOF' | 'DOCUMENT' | 'LOGIN' | 'OTHER';
  readonly label: string;
}

interface CloseTicketInput {
  readonly ticketId: string;
  readonly closedBy: string;
}

/**
 * Support ticket CRUD. Donor parity: altshop does not have a dedicated
 * support module — this is a rezeis-admin addition for operator workflows.
 */
@Injectable()
export class SupportTicketsService {
  public constructor(
    private readonly prismaService: PrismaService,
    @Optional() private readonly realtime?: UserRealtimeService,
  ) {}

  public async list(query: ListTicketsQuery) {
    const where: Prisma.SupportTicketWhereInput = {
      userId: query.userId,
    };
    if (query.userTelegramId !== undefined) {
      where.user = { telegramId: query.userTelegramId };
    }
    if (query.channel !== undefined) {
      where.channel = query.channel;
    }
    // Active queue (OPEN/WAITING_REPLY) vs archive (CLOSED). The archive is
    // gated by `support_tickets.archive` in the controller — never widen it
    // here.
    if (query.archived === true) {
      where.status = SupportTicketStatus.CLOSED;
    } else if (query.status !== undefined && query.status !== SupportTicketStatus.CLOSED) {
      where.status = query.status;
    } else if (query.allStatuses === true) {
      // No status filter: return the full history (active + archived) for the
      // scope. The cabinet uses this so a user can re-open and read their
      // CLOSED conversations (read-only chat) instead of losing them.
    } else {
      where.status = { in: [SupportTicketStatus.OPEN, SupportTicketStatus.WAITING_REPLY] };
    }
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const [items, total] = await Promise.all([
      this.prismaService.supportTicket.findMany({
        where,
        include: {
          messages: { orderBy: { createdAt: 'asc' }, take: 1 },
          user: {
            select: {
              id: true,
              telegramId: true,
              name: true,
              username: true,
              email: true,
              webAccount: { select: { login: true, email: true } },
              // ── What support is actually dealing with ──────────────────
              //
              // Identity alone answers "who is writing" and nothing about
              // their situation, so an operator opened every ticket by asking
              // the same three questions the panel already knew the answers
              // to. All of it is collected today and none of it was shown.
              //
              // `firstTrafficAt` is the one that changes the reply most: a
              // customer who has NEVER had traffic has a setup problem, and one
              // who had traffic yesterday has something else entirely. Those
              // two get opposite first answers, and the difference is invisible
              // from the message text.
              isBlocked: true,
              firstTrafficAt: true,
              lastSurface: true,
              lastFormFactor: true,
              lastOs: true,
              lastSeenAt: true,
              subscriptions: {
                select: { status: true, expiresAt: true, isTrial: true },
                orderBy: { createdAt: 'desc' },
                // The current one. A history of six is a different screen's
                // job; support needs to know what is live right now.
                take: 1,
              },
            },
          },
          guest: {
            select: {
              id: true,
              email: true,
              displayName: true,
              // What the operator judges before silencing a device, and what
              // the silence button needs in order to name one.
              flaggedReason: true,
              installId: true,
              deviceHash: true,
            },
          },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: limit,
        skip: offset,
      }),
      this.prismaService.supportTicket.count({ where }),
    ]);
    return { items, total };
  }

  /** Lightweight archived/closed check used to gate reads by permission. */
  public async isArchived(ticketId: string): Promise<boolean> {
    const ticket = await this.prismaService.supportTicket.findUnique({
      where: { id: ticketId },
      select: { archivedAt: true, status: true },
    });
    if (ticket === null) return false;
    return ticket.archivedAt !== null || ticket.status === SupportTicketStatus.CLOSED;
  }

  public async getById(ticketId: string) {
    const ticket = await this.prismaService.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
          include: {
            attachments: {
              // `purgedAt` belongs here or the whole reclaim feature is
              // invisible: this is the ONLY loader behind all three detail
              // surfaces, every serializer writes `a.purgedAt ?? null` over
              // the row, and an unselected column is simply absent — so the
              // wire said `null` for every attachment, no tombstone ever
              // rendered, and the purge button never stopped offering itself.
              select: {
                id: true,
                filename: true,
                mimeType: true,
                sizeBytes: true,
                purgedAt: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
        docRequests: { orderBy: { createdAt: 'asc' } },
        // The guest, WITHOUT WHICH the whole anonymous-support feature is
        // invisible and inoperable. `list()` fetched it; this method did not,
        // so the detail response carried `guest: null` for every guest ticket
        // — no contact, no flag, no device — and `silenceDevice` refused every
        // call with "this ticket has no guest conversation" on tickets that
        // plainly had one. The silence button, the only thing in the design
        // allowed to refuse anybody, could never be pressed.
        guest: {
          select: {
            id: true,
            email: true,
            displayName: true,
            flaggedReason: true,
            installId: true,
            deviceHash: true,
          },
        },
        user: {
          select: {
            id: true,
            telegramId: true,
            name: true,
            username: true,
            email: true,
            language: true,
            webAccount: { select: { login: true, email: true } },
          },
        },
      },
    });
    if (ticket === null) {
      throw new NotFoundException('Support ticket not found');
    }
    return ticket;
  }

  public async reopen(ticketId: string) {
    const ticket = await this.prismaService.supportTicket.findUnique({
      where: { id: ticketId },
      select: { id: true, status: true },
    });
    if (ticket === null) {
      throw new NotFoundException('Support ticket not found');
    }
    const saved = await this.prismaService.supportTicket.update({
      where: { id: ticketId },
      data: {
        status: SupportTicketStatus.OPEN,
        closedAt: null,
        closedBy: null,
        archivedAt: null,
      },
    });
    this.realtime?.supportChanged(saved.userId);
    return saved;
  }

  public async create(input: CreateTicketInput) {
    const saved = await this.prismaService.supportTicket.create({
      data: {
        userId: input.userId,
        subject: input.subject,
        status: SupportTicketStatus.OPEN,
      },
    });
    this.realtime?.supportChanged(saved.userId);
    return saved;
  }

  /**
   * Open a ticket WITH a client, on the operator's initiative — the thread
   * and its first message land together or not at all.
   *
   * ── Why this does not go through `addMessage` ─────────────────────────
   *
   * `addMessage` flips OPEN → WAITING_REPLY on any ADMIN message, which is
   * right for a reply and wrong for an opening line: the ticket would be
   * born in the status the panel's default filter hides, so an operator
   * would create a conversation and watch it vanish from their own list.
   * The cabinet would label it «Ответ» — a reply to nothing.
   *
   * OPEN is also what an unchanged cabinet renders correctly («Открыт»),
   * which matters because the panel ships ahead of it. The normal flow
   * resumes from the operator's SECOND message.
   */
  public async createByAdmin(input: CreateByAdminInput) {
    const saved = await this.prismaService.$transaction(async (tx) => {
      const ticket = await tx.supportTicket.create({
        data: {
          userId: input.userId,
          subject: input.subject,
          status: SupportTicketStatus.OPEN,
        },
      });
      await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorType: 'ADMIN',
          authorId: input.adminId,
          content: input.content,
        },
      });
      return ticket;
    });
    this.realtime?.supportChanged(saved.userId);
    return saved;
  }

  /**
   * Create a guest-owned (anonymous) ticket. Channel is GUEST and there is
   * no `userId` — the owner-exclusivity CHECK in the DB enforces that exactly
   * one of user_id / guest_id is set.
   */
  public async createGuest(input: CreateGuestTicketInput) {
    return this.prismaService.supportTicket.create({
      data: {
        guestId: input.guestId,
        channel: 'GUEST',
        subject: input.subject,
        status: SupportTicketStatus.OPEN,
      },
    });
  }

  public async addMessage(input: AddMessageInput) {
    const ticket = await this.prismaService.supportTicket.findUnique({
      where: { id: input.ticketId },
      select: { id: true, status: true, userId: true },
    });
    if (ticket === null) {
      throw new NotFoundException('Support ticket not found');
    }
    const message = await this.prismaService.supportTicketMessage.create({
      data: {
        ticketId: input.ticketId,
        authorType: input.authorType,
        authorId: input.authorId,
        content: input.content,
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      },
    });
    // The ticket row is touched on EVERY message, not only when the status
    // moves. `updatedAt` is what both lists sort by and what the panel and
    // the cabinet print as the thread's time, so leaving it alone sank an
    // active conversation below dormant ones the moment the status stopped
    // changing — that is every operator message after the first, and every
    // client message on an already-OPEN thread.
    //
    // Writing the same status back when nothing transitions is deliberate:
    // `@updatedAt` fires on the update, so one statement serves both.
    //
    // But the status in hand was read before the message was created, and a
    // `close()` can commit inside that window — an operator pressing Close
    // while the customer's reply is in flight is not exotic. A plain write
    // would then put the ticket back to OPEN while `closedAt`, `closedBy` and
    // `archivedAt` stayed set: archived by one query, active by another, and
    // present in neither list correctly. So compare-and-swap on the status we
    // actually read.
    //
    // An operator's own message also takes the thread from the AI assistant:
    // a human answered, and the assistant must not talk over them. Same
    // statement, so there is no instant where the reply is stored and the
    // assistant still leads.
    const takeover = isOperatorMessage(input) ? { aiActive: false } : {};
    const moved = await this.prismaService.supportTicket.updateMany({
      where: { id: input.ticketId, status: ticket.status },
      data: { status: nextTicketStatus(ticket.status, input.authorType), ...takeover },
    });
    if (moved.count === 0) {
      // Somebody moved it. Decide again from what is stored now — a message
      // arriving on a just-closed ticket leaves it closed — and touch the row
      // either way, because the sort order still has to follow the reply.
      const fresh = await this.prismaService.supportTicket.findUnique({
        where: { id: input.ticketId },
        select: { status: true },
      });
      if (fresh !== null) {
        await this.prismaService.supportTicket.update({
          where: { id: input.ticketId },
          data: { status: nextTicketStatus(fresh.status, input.authorType), ...takeover },
        });
      }
    }
    // A user/guest reply satisfies the oldest still-pending document request
    // on the ticket (fulfillment "by a message" — the operator can still
    // cancel or ask again). SYSTEM/ADMIN messages never fulfill.
    if (input.authorType === 'USER') {
      await this.fulfillOldestPendingRequest(input.ticketId, message.id);
    }
    this.realtime?.supportChanged(ticket.userId);
    return message;
  }

  /**
   * Create an operator document request and surface it inline as a SYSTEM
   * message so the visitor sees the ask. Returns the created request.
   */
  public async createDocumentRequest(input: CreateDocumentRequestInput) {
    const ticket = await this.prismaService.supportTicket.findUnique({
      where: { id: input.ticketId },
      select: { id: true },
    });
    if (ticket === null) {
      throw new NotFoundException('Support ticket not found');
    }
    const request = await this.prismaService.supportDocumentRequest.create({
      data: {
        ticketId: input.ticketId,
        requestedBy: input.requestedBy,
        kind: input.kind,
        label: input.label,
      },
    });
    await this.addMessage({
      ticketId: input.ticketId,
      authorType: 'SYSTEM',
      authorId: input.requestedBy,
      content: input.label,
      metadata: { type: 'document_request', docRequestId: request.id, kind: input.kind },
    });
    return request;
  }

  /** Mark the oldest PENDING request on a ticket FULFILLED by `messageId`. */
  private async fulfillOldestPendingRequest(ticketId: string, messageId: string): Promise<void> {
    const pending = await this.prismaService.supportDocumentRequest.findFirst({
      where: { ticketId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (pending === null) return;
    await this.prismaService.supportDocumentRequest.update({
      where: { id: pending.id },
      data: { status: 'FULFILLED', fulfilledMessageId: messageId },
    });
  }

  public async close(input: CloseTicketInput) {
    const ticket = await this.prismaService.supportTicket.findUnique({
      where: { id: input.ticketId },
      select: { id: true, status: true },
    });
    if (ticket === null) {
      throw new NotFoundException('Support ticket not found');
    }
    const saved = await this.prismaService.supportTicket.update({
      where: { id: input.ticketId },
      data: {
        status: SupportTicketStatus.CLOSED,
        closedAt: new Date(),
        archivedAt: new Date(),
        closedBy: input.closedBy,
      },
    });
    this.realtime?.supportChanged(saved.userId);
    return saved;
  }

  public async getStats() {
    const [open, waitingReply, closed, total] = await Promise.all([
      this.prismaService.supportTicket.count({ where: { status: SupportTicketStatus.OPEN } }),
      this.prismaService.supportTicket.count({ where: { status: SupportTicketStatus.WAITING_REPLY } }),
      this.prismaService.supportTicket.count({ where: { status: SupportTicketStatus.CLOSED } }),
      this.prismaService.supportTicket.count(),
    ]);
    return { open, waitingReply, closed, total };
  }
}
