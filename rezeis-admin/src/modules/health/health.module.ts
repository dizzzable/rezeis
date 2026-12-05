import { Module } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

import {
  HEALTH_PROBED_QUEUE_NAMES,
  QUEUE_HEALTH_PROBES,
} from '../../common/queue/queue-health.constants';
import { RemnawaveModule } from '../remnawave/remnawave.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

/**
 * Health check module — provides /api/health, /api/health/live, /api/health/ready.
 *
 * Injects every BullMQ queue a processor consumes (not one sample queue, which
 * is what it used to probe), so "queues up" means all sixteen, and a queue
 * whose workers all died is visible instead of hidden behind a busy broadcast
 * stream.
 *
 * `RemnawaveModule` is here for ONE probe: whether the panel this deployment
 * drives still answers. The edge is one-way — nothing under `modules/remnawave`
 * imports health — so there is no cycle to introduce.
 */
@Module({
  imports: [
    BullModule.registerQueue(...HEALTH_PROBED_QUEUE_NAMES.map((name) => ({ name }))),
    RemnawaveModule,
  ],
  controllers: [HealthController],
  providers: [
    HealthService,
    {
      provide: QUEUE_HEALTH_PROBES,
      useFactory: (...queues: Queue[]) => queues,
      inject: HEALTH_PROBED_QUEUE_NAMES.map((name) => getQueueToken(name)),
    },
  ],
})
export class HealthModule {}
