import {
  BadGatewayException, Body, Controller, GoneException, Header, HttpCode, HttpException,
  Module, Optional, Post, ServiceUnavailableException, UseGuards, type DynamicModule,
} from '@nestjs/common';

import { ConfigModule } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { ConnectOperator, ConnectSettingsController, connectEnvironment } from './neix-connect-operator';
import { ConnectRenewal } from './neix-connect-renewal';
import { NeixConnectScheduler } from './neix-connect-scheduler';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { InternalAdminAuthGuard } from '../auth/guards/internal-admin-auth.guard';
import { NeixConnectFailure, type NeixCallbackPolicy, type NeixConnectAttemptClient } from './neix-connect-attempt';
import { NeixConnectSessions } from './neix-connect-sessions';
import { connectConfig, type EventSettings } from './neix-connect-config';
import { NeixConnectEvents, NeixWebhookController } from './neix-connect-events';
import { neixRestClient } from './neix-connect-rest';
import { NeixConnectService } from './neix-connect.service';

@Controller('internal/neix-connect')
@UseGuards(InternalAdminAuthGuard)
@SkipThrottle()
export class InternalNeixConnectController {
  constructor(private readonly service: NeixConnectService, private readonly sessions: NeixConnectSessions,
    @Optional() private readonly operator?: ConnectOperator) {}

  @Post('session')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  session(@Body() body: unknown) {
    return this.run(() => this.sessions.handle(body));
  }

  @Post('attempt')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  attempt(@Body() body: unknown) {
    return this.run(async () => {
      await this.operator?.requireEnabled();
      return this.service.handle(body);
    });
  }

  private async run<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (error instanceof NeixConnectFailure) {
        if (error.status === 410) throw new GoneException();
        if ([401, 403, 404, 409, 422, 429].includes(error.status)) {
          throw new HttpException('Connect request refused', error.status);
        }
        throw new BadGatewayException();
      }
      throw new ServiceUnavailableException();
    }
  }
}

/** No transport, webhook, timers or cabinet endpoints when the installation switch is off. */
@Module({})
export class NeixConnectModule {
  static async forEnvironment(): Promise<DynamicModule> {
    await ConfigModule.envVariablesLoaded;
    const cfg = connectEnvironment(process.env);
    const operator = {
      provide: ConnectOperator, inject: [PrismaService],
      useFactory: (db: PrismaService) => new ConnectOperator(db, cfg?.project ?? null),
    };
    if (!cfg) return {
      module: NeixConnectModule, imports: [AuthModule], controllers: [ConnectSettingsController], providers: [operator],
    };
    const [{ PaymentsModule }, { SubscriptionsModule }, { PaymentGatewayRegistryService },
      { SubscriptionRenewalService }, { PaymentsRenewalCheckoutService }] = await Promise.all([
      import('../payments/payments.module'), import('../subscriptions/subscriptions.module'),
      import('../payments/services/payment-gateway-registry.service'),
      import('../subscriptions/services/subscription-renewal.service'),
      import('../payments/services/payments-renewal-checkout.service'),
    ]);
    const { apiOrigin, projectKey, project, webhookSecret, previous, reminders, leadHours, ...policy } = cfg;
    const transport = neixRestClient(apiOrigin, projectKey);
    return {
      module: NeixConnectModule,
      imports: [AuthModule, PaymentsModule, SubscriptionsModule],
      controllers: [ConnectSettingsController, InternalNeixConnectController, NeixWebhookController],
      providers: [operator, {
        provide: NeixConnectService, inject: [PrismaService],
        useFactory: (db: PrismaService) => new NeixConnectService(db, transport, project, policy),
      }, {
        provide: NeixConnectEvents, inject: [PrismaService],
        useFactory: (db: PrismaService) => new NeixConnectEvents(db, transport,
          { project, webhookSecret, previous, reminders, leadHours }),
      }, {
        provide: ConnectRenewal, inject: [PaymentGatewayRegistryService, SubscriptionRenewalService, PaymentsRenewalCheckoutService],
        useFactory: (...deps: ConstructorParameters<typeof ConnectRenewal>) => new ConnectRenewal(...deps),
      }, {
        provide: NeixConnectSessions, inject: [PrismaService, ConnectOperator, ConnectRenewal],
        useFactory: (db: PrismaService, controls: ConnectOperator, renewal: ConnectRenewal) =>
          new NeixConnectSessions(db, transport, project, controls, renewal),
      }, {
        provide: NeixConnectScheduler, inject: [ConnectOperator, NeixConnectService, NeixConnectEvents],
        useFactory: (controls: ConnectOperator, service: NeixConnectService, events: NeixConnectEvents) =>
          new NeixConnectScheduler(controls, transport, service, events),
      }],
    };
  }

  static configure(input: unknown): DynamicModule {
    const parsed = connectConfig.safeParse(input);
    if (!parsed.success) throw new Error('Invalid NEIX Connect configuration');
    const { apiOrigin, projectKey, project, webhookSecret, previous, reminders, leadHours, ...policy } = parsed.data;
    return this.register(neixRestClient(apiOrigin, projectKey), project, policy,
      { project, webhookSecret, previous, reminders, leadHours });
  }

  static register(client: NeixConnectAttemptClient, project: string, policy: NeixCallbackPolicy, events?: EventSettings): DynamicModule {
    if (events && events.project !== project) throw new Error('Invalid NEIX Connect project');
    return {
      module: NeixConnectModule,
      imports: [AuthModule],
      controllers: [InternalNeixConnectController, ...(events ? [NeixWebhookController] : [])],
      exports: events ? [NeixConnectEvents] : [],
      providers: [...(events ? [{
        provide: NeixConnectEvents, inject: [PrismaService],
        useFactory: (db: PrismaService) => new NeixConnectEvents(db, client, events),
      }] : []), {
        provide: NeixConnectSessions, inject: [PrismaService],
        useFactory: (db: PrismaService) => new NeixConnectSessions(db, client, project),
      }, {
        provide: NeixConnectService, inject: [PrismaService],
        useFactory: (db: PrismaService) => new NeixConnectService(db, client, project, policy),
      }],
    };
  }
}
