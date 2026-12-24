import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { OutboundHttpModule } from '../../common/http/outbound-http.module';
import { AddOnsModule } from '../add-ons/add-ons.module';
import { AddOnEntitlementsModule } from '../add-on-entitlements/add-on-entitlements.module';
import { AddOnSwitchesModule } from '../add-on-entitlements/switches/add-on-switches.module';
import { ExtensionsModule } from '../extensions/extensions.module';
import { AuthModule } from '../auth/auth.module';
import { PartnersModule } from '../partners/partners.module';
import { AdvertisingModule } from '../advertising/advertising.module';
import { ReiwaPublicLinksModule } from '../advertising/reiwa-public-links.module';
import { PlansModule } from '../plans/plans.module';
import { ProfileSyncModule } from '../profile-sync/profile-sync.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PointsModule } from '../points/points.module';
import { ReferralsModule } from '../referrals/referrals.module';
import { RemnawaveModule } from '../remnawave/remnawave.module';
import { SettingsModule } from '../settings/settings.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PAYMENT_RECONCILIATION_QUEUE } from './constants/payment-reconciliation.constant';
import { MOY_NALOG_QUEUE } from './constants/moy-nalog.constant';
import { AdminPaymentAutopayController } from './controllers/admin-payment-autopay.controller';
import { AdminPaymentAutopayRegistryController } from './controllers/admin-payment-autopay-registry.controller';
import { AdminPaymentGatewaysController } from './controllers/admin-payment-gateways.controller';
import { AdminMoyNalogReceiptsController } from './controllers/admin-moy-nalog-receipts.controller';
import { AdminAddOnGrantsController } from './controllers/admin-add-on-grants.controller';
import { AdminPaymentReconciliationController } from './controllers/admin-payment-reconciliation.controller';
import { AdminPaymentTransactionsController } from './controllers/admin-payment-transactions.controller';
import { AdminPaymentWebhooksController } from './controllers/admin-payment-webhooks.controller';
import { InternalPaymentWebhooksController } from './controllers/internal-payment-webhooks.controller';
import { InternalPaymentsController } from './controllers/internal-payments.controller';
import { InternalAddOnsPartnerBalanceController } from './controllers/internal-addons-partner-balance.controller';
import { InternalAddOnsPurchaseController } from './controllers/internal-addons-purchase.controller';
import { PublicPaymentWebhooksController } from './controllers/public-payment-webhooks.controller';
import { PaymentReconciliationProcessor } from './processors/payment-reconciliation.processor';
import { MoyNalogProcessor } from './processors/moy-nalog.processor';
import { AdminAutopayService } from './services/admin-autopay.service';
import { AddOnRefundService } from './services/addon-refund.service';
import { PaymentAutoRetryService } from './services/payment-auto-retry.service';
import { AntilopayKeyCheckService } from './services/antilopay-key-check.service';
import { AntilopayStatusService } from './services/antilopay-status.service';
import { PlategaStatusService } from './services/platega-status.service';
import { PlategaRefundStatusService } from './services/platega-refund-status.service';
import { CasheraRefundStatusService } from './services/cashera-refund-status.service';
import { CasheraStatusService } from './services/cashera-status.service';
import { RefundedDaysWithdrawalService } from './services/refunded-days-withdrawal.service';
import { PaymentPendingExpiryService } from './services/payment-pending-expiry.service';
import { PaymentOpsAlertService } from './services/payment-ops-alert.service';
import { PaymentProviderExecutionService } from './services/payment-provider-execution.service';
import { PaymentGatewayRegistryService } from './services/payment-gateway-registry.service';
import { PaymentWebhookInboxService } from './services/payment-webhook-inbox.service';
import { PaymentWebhookIngressService } from './services/payment-webhook-ingress.service';
import { PaymentWebhookNormalizerService } from './services/payment-webhook-normalizer.service';
import { PaymentWebhookOpsService } from './services/payment-webhook-ops.service';
import { PaymentWebhookPayloadRedactionService } from './services/payment-webhook-payload-redaction.service';
import { PaymentReconciliationService } from './services/payment-reconciliation.service';
import { MoyNalogApiService } from './services/moy-nalog-api.service';
import { MoyNalogQueueService } from './services/moy-nalog-queue.service';
import { PaymentSubscriptionMutationService } from './services/payment-subscription-mutation.service';
import { PaymentsCheckoutService } from './services/payments-checkout.service';
import { PaymentsRenewalCheckoutService } from './services/payments-renewal-checkout.service';
import { PaymentRefundService } from './services/payment-refund.service';
import { PaymentsTransactionsService } from './services/payments-transactions.service';
import { AddOnPurchaseService } from './services/addon-purchase.service';
import { AddOnFulfillmentRecoveryService } from './services/add-on-fulfillment-recovery.service';
import { PartnerBalancePaymentService } from './services/partner-balance-payment.service';
import { TelegramStarsWebhookService } from './services/telegram-stars-webhook.service';
import { SavedPaymentMethodService } from './services/saved-payment-method.service';
import { PaymentMethodSetupService } from './services/payment-method-setup.service';
import { ProviderSubscriptionService } from './services/provider-subscription.service';
import { YookassaPaymentVerificationService } from './services/yookassa-payment-verification.service';

@Module({
  imports: [
    AuthModule,
    ExtensionsModule,
    OutboundHttpModule,
    AddOnEntitlementsModule,
    // The stage switches («Доп. услуги» → «Настройки»): the fulfilment, the
    // add-on checkout and the refund read them. Not `@Global()` either.
    AddOnSwitchesModule,
    // For `TrafficResetService`: a paid RESET_TRAFFIC add-on is performed on the
    // panel after the fulfilment transaction commits. Neither module is
    // `@Global()`, so without this the capture path would compile, run, and
    // leave every purchased reset unapplied.
    AddOnsModule,
    RemnawaveModule,
    SubscriptionsModule,
    PlansModule,
    PartnersModule,
    AdvertisingModule,
    // For the cabinet's address a payer is sent back to, and the host of the
    // buyer address on an invoice (`PaymentProviderExecutionService`). The
    // resolver the ads and the letters use; `AdvertisingModule` imports it
    // but does not export it.
    ReiwaPublicLinksModule,
    ReferralsModule,
    // For `PointsCashbackService`: the post-fulfilment cashback hook and its
    // refund reversal in `PaymentReconciliationService`.
    PointsModule,
    // For the "cashback credited" message the same hook sends. It lives here
    // rather than in `PointsModule` so a module that only moves a balance
    // does not drag the whole notification stack along.
    NotificationsModule,
    SettingsModule,
    ProfileSyncModule,
    BullModule.registerQueue({
      name: PAYMENT_RECONCILIATION_QUEUE,
    }),
    BullModule.registerQueue({
      name: MOY_NALOG_QUEUE,
    }),
  ],
  controllers: [
    AdminAddOnGrantsController,
    AdminPaymentAutopayController,
    AdminPaymentAutopayRegistryController,
    AdminPaymentGatewaysController,
    AdminMoyNalogReceiptsController,
    AdminPaymentTransactionsController,
    AdminPaymentWebhooksController,
    AdminPaymentReconciliationController,
    PublicPaymentWebhooksController,
    InternalPaymentWebhooksController,
    InternalPaymentsController,
    InternalAddOnsPurchaseController,
    InternalAddOnsPartnerBalanceController,
  ],
  providers: [
    AdminAutopayService,
    AddOnRefundService,
    PaymentGatewayRegistryService,
    PaymentsTransactionsService,
    PaymentRefundService,
    PaymentsCheckoutService,
    PaymentsRenewalCheckoutService,
    AddOnPurchaseService,
    PartnerBalancePaymentService,
    PaymentOpsAlertService,
    PaymentProviderExecutionService,
    PaymentWebhookNormalizerService,
    PaymentWebhookInboxService,
    PaymentWebhookPayloadRedactionService,
    PaymentWebhookIngressService,
    PaymentWebhookOpsService,
    TelegramStarsWebhookService,
    PaymentSubscriptionMutationService,
    YookassaPaymentVerificationService,
    PaymentReconciliationService,
    PaymentReconciliationProcessor,
    MoyNalogApiService,
    MoyNalogQueueService,
    MoyNalogProcessor,
    PaymentAutoRetryService,
    PaymentPendingExpiryService,
    AntilopayStatusService,
    PlategaStatusService,
    PlategaRefundStatusService,
    CasheraRefundStatusService,
    CasheraStatusService,
    RefundedDaysWithdrawalService,
    AntilopayKeyCheckService,
    AddOnFulfillmentRecoveryService,
    SavedPaymentMethodService,
    PaymentMethodSetupService,
    ProviderSubscriptionService,
  ],
  exports: [
    PaymentGatewayRegistryService,
    SavedPaymentMethodService,
    PaymentMethodSetupService,
    PaymentsRenewalCheckoutService,
    ProviderSubscriptionService,
  ],
})
export class PaymentsModule {}
