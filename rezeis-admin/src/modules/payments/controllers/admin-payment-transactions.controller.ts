import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { CreateTransactionDraftDto } from '../dto/create-transaction-draft.dto';
import { AdminPaymentCheckoutDto } from '../dto/admin-payment-checkout.dto';
import { ListTransactionsQueryDto } from '../dto/list-transactions-query.dto';
import { RefundTransactionDto } from '../dto/refund-transaction.dto';
import { AdminPaymentTransactionInterface } from '../interfaces/admin-payment-transaction.interface';
import { InternalPaymentCheckoutInterface } from '../interfaces/internal-payment-checkout.interface';
import { PaymentsCheckoutService } from '../services/payments-checkout.service';
import {
  PaymentRefundService,
  ProviderRefundRecordResultInterface,
  RefundEligibilityInterface,
  RefundResultInterface,
  WithheldRefundRecordResultInterface,
} from '../services/payment-refund.service';
import { PaymentsTransactionsService } from '../services/payments-transactions.service';
import {
  PlategaRefundRecheckResultInterface,
  PlategaRefundStatusService,
} from '../services/platega-refund-status.service';
import {
  PaymentCancelResultInterface,
  PaymentPendingExpiryService,
  PaymentRecheckResultInterface,
} from '../services/payment-pending-expiry.service';

@Controller('admin/payments/transactions')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
export class AdminPaymentTransactionsController {
  public constructor(
    private readonly paymentsTransactionsService: PaymentsTransactionsService,
    private readonly paymentRefundService: PaymentRefundService,
    private readonly paymentPendingExpiryService: PaymentPendingExpiryService,
    private readonly plategaRefundStatusService: PlategaRefundStatusService,
    /** «Выставить счёт» only: the same checkout path the cabinet uses. */
    private readonly paymentsCheckoutService: PaymentsCheckoutService,
  ) {}

  @Get()
  @RequirePermission('payments', 'view')
  public async listTransactions(
    @Query() query: ListTransactionsQueryDto,
  ): Promise<{ readonly items: readonly AdminPaymentTransactionInterface[]; readonly total: number }> {
    return this.paymentsTransactionsService.listTransactions(query);
  }

  @Post('draft')
  @RequirePermission('payments', 'create')
  public async createDraft(
    @Body() input: CreateTransactionDraftDto,
  ): Promise<AdminPaymentTransactionInterface> {
    return this.paymentsTransactionsService.createDraft(input);
  }

  /**
   * The list as CSV, with the same filters (`payments:export`).
   *
   * Promised by the permission catalog since the panel had no export at all:
   * the Finance role carried `payments:export` and the catalogue line said the
   * right "has no effect yet" — a dead grant. Streamed from Postgres page by
   * page, so a year's ledger does not have to fit in memory.
   */
  @Get('export.csv')
  @RequirePermission('payments', 'export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="payments.csv"')
  public async exportTransactionsCsv(
    @Query() query: ListTransactionsQueryDto,
  ): Promise<StreamableFile> {
    return new StreamableFile(await this.paymentsTransactionsService.streamTransactionsCsv(query), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="payments.csv"',
    });
  }

  /**
   * Whether this transaction can be refunded (and how much is left). Read-only,
   * so it rides on `payments:view` — the panel calls it to decide whether to
   * offer the refund control at all.
   */
  @Get(':transactionId/refund-eligibility')
  @RequirePermission('payments', 'view')
  public async getRefundEligibility(
    @Param('transactionId') transactionId: string,
  ): Promise<RefundEligibilityInterface> {
    return this.paymentRefundService.getEligibility(transactionId);
  }

  /**
   * «Отменить счёт» — an unpaid checkout cancelled by an operator instead of by
   * the buyer, who has had this in the cabinet all along
   * (`internal-payments.controller.ts` → `abandonPendingCheckout`). Without it
   * the operator waited out the 30-minute sweep while a paid-trial reservation
   * stayed held, which is exactly the harm the cabinet's own version documents.
   *
   * `payments:edit`, not `payments:refund`: no money moves — the invoice has not
   * been paid. What it may cancel is narrow on purpose (see
   * `PaymentPendingExpiryService.cancelPendingPayment`): only a row with no
   * provider invoice yet, never one on the manual-review queue, never one whose
   * provider-create request is in flight.
   */
  @Post(':transactionId/cancel')
  @RequirePermission('payments', 'edit')
  @HttpCode(HttpStatus.OK)
  public async cancelTransaction(
    @Param('transactionId') transactionId: string,
    @CurrentAdmin() actor: CurrentAdminInterface,
  ): Promise<PaymentCancelResultInterface> {
    return this.paymentPendingExpiryService.recordOperation(transactionId, actor.id, 'cancelDraft',
      () => this.paymentPendingExpiryService.cancelPendingPayment(transactionId));
  }

  @Get(':transactionId/invoice-history')
  @RequirePermission('payments', 'view')
  @Header('Cache-Control', 'private, no-store')
  public async invoiceHistory(@Param('transactionId') transactionId: string) {
    return this.paymentPendingExpiryService.invoiceHistory(transactionId);
  }

  /** Releasing reserved funds requires the same permission as issuing a refund. */
  @Post(':transactionId/release-authorization')
  @RequirePermission('payments', 'refund')
  @HttpCode(HttpStatus.OK)
  public async releaseAuthorization(
    @Param('transactionId') transactionId: string,
    @CurrentAdmin() actor: CurrentAdminInterface,
  ): Promise<PaymentCancelResultInterface> {
    return this.paymentPendingExpiryService.recordOperation(transactionId, actor.id, 'releaseHold',
      () => this.paymentPendingExpiryService.releaseAuthorization(transactionId));
  }

  /**
   * «Выставить счёт» — a link to pay, made by the panel for the customer
   * support is talking to (the same invoice again, through the cabinet's own
   * checkout path). The response carries `checkoutUrl`, which no admin payment
   * interface had because the panel never issued one.
   *
   * `payments:create`: it creates a checkout, as `draft` does. It moves no money
   * — whether the customer pays is theirs, and the ordinary webhook path
   * delivers it when they do.
   */
  @Post(':transactionId/checkout')
  @RequirePermission('payments', 'create')
  @HttpCode(HttpStatus.OK)
  public async checkoutTransaction(
    @Param('transactionId') transactionId: string,
    @Body() input: AdminPaymentCheckoutDto,
  ): Promise<InternalPaymentCheckoutInterface> {
    return this.paymentsCheckoutService.adminCheckout({
      transactionId,
      ...(input.gatewayType === undefined ? {} : { gatewayType: input.gatewayType }),
    });
  }

  /**
   * «Перепросить статус» for a payment still waiting for money: asks the
   * provider now, the same way the five-minute sweep asks, and applies its
   * answer — a payment it calls paid is fulfilled, one it calls dead is
   * cancelled.
   *
   * `payments:edit`, not `payments:refund`: asking moves no money of its own;
   * whatever the provider answers then runs its normal path (fulfilment or a
   * cancellation on the provider's authority, which the sweep would have made
   * on its next tick anyway).
   */
  @Post(':transactionId/recheck')
  @RequirePermission('payments', 'edit')
  @HttpCode(HttpStatus.OK)
  public async recheckTransaction(
    @Param('transactionId') transactionId: string,
    @CurrentAdmin() actor: CurrentAdminInterface,
  ): Promise<PaymentRecheckResultInterface> {
    return this.paymentPendingExpiryService.recordOperation(transactionId, actor.id, 'recheck',
      () => this.paymentPendingExpiryService.recheckPendingPayment(transactionId));
  }

  /**
   * «Перепросить у провайдера» for a refund the panel issued at Platega.
   *
   * A full Platega refund is booked as money back at once, and a decline of one
   * sends no callback at all, so the panel asks instead (`PlategaRefundStatusService`):
   * twice an hour for a refund still waiting, and here on an operator's demand —
   * the button sits where the watch booked that decline.
   *
   * `payments:edit`, as the payment's own «Перепросить статус»: asking moves no
   * money. Whatever the answer says then runs its normal path, which the
   * scheduled pass would have run on its next tick anyway.
   */
  @Post(':transactionId/refund-recheck')
  @RequirePermission('payments', 'edit')
  @HttpCode(HttpStatus.OK)
  public async recheckRefund(
    @Param('transactionId') transactionId: string,
  ): Promise<PlategaRefundRecheckResultInterface> {
    return this.plategaRefundStatusService.recheckRefund(transactionId);
  }

  /**
   * Issues the refund at the provider. Gated on the dedicated `payments:refund`
   * permission — this moves real money and is not something a role with plain
   * transaction-edit rights should inherit.
   */
  @Post(':transactionId/refund')
  @RequirePermission('payments', 'refund')
  public async refundTransaction(
    @Param('transactionId') transactionId: string,
    @Body() input: RefundTransactionDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<RefundResultInterface> {
    return this.paymentRefundService.refundTransaction({
      transactionId,
      amount: input.amount ?? null,
      reason: input.reason ?? null,
      cancelPurchase: input.cancelPurchase ?? null,
      currentAdmin,
      requestMetadata: extractRequestMetadata(request),
    });
  }

  /**
   * «Отметить возврат»: records that a withheld payment's money was returned at
   * the provider, and runs the reversal a provider's refund notification runs.
   * Withheld payments only, any gateway; nothing is sent to the provider.
   * The same `payments:refund` as the refund above: it books money as returned.
   *
   * Kept beside `provider-refund`, which does the same for a withheld payment:
   * the withheld section of the payment's details posts here, and so does a
   * panel tab opened before an update.
   */
  @Post(':transactionId/withheld-refund')
  @RequirePermission('payments', 'refund')
  public async recordWithheldRefund(
    @Param('transactionId') transactionId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<WithheldRefundRecordResultInterface> {
    return this.paymentRefundService.recordWithheldRefund({
      transactionId,
      currentAdmin,
      requestMetadata: extractRequestMetadata(request),
    });
  }

  /**
   * «Отметить возврат» for any payment the panel does not refund itself
   * (every gateway but ЮKassa): the operator returned the money at the
   * provider, and the panel runs the reversal a provider's refund notice runs —
   * commission, cashback, the subscription, the autopay (no «Мой налог»
   * receipt: the panel files those for ЮKassa payments only). Nothing
   * is sent to the provider, and the answer does not wait on one. A withheld
   * payment is handled as `withheld-refund` handles it. `payments:refund`: it
   * books money as returned.
   */
  @Post(':transactionId/provider-refund')
  @RequirePermission('payments', 'refund')
  public async recordProviderRefund(
    @Param('transactionId') transactionId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<ProviderRefundRecordResultInterface> {
    return this.paymentRefundService.recordProviderRefund({
      transactionId,
      currentAdmin,
      requestMetadata: extractRequestMetadata(request),
    });
  }
}
