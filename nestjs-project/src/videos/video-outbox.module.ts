import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import videoConfig from '../config/video.config';
import { OutboxPublisher } from './outbox-publisher';
import { OutboxRepository } from './outbox.repository';
import { VIDEO_QUEUE_TOKEN } from './video-processing-message';

@Module({
  imports: [
    BullModule.registerQueueAsync({
      name: VIDEO_QUEUE_TOKEN,
      imports: [ConfigModule.forFeature(videoConfig)],
      inject: [videoConfig.KEY],
      useFactory: (config: ConfigType<typeof videoConfig>) => ({
        name: config.queueName,
        connection: {
          ...config.redis,
          connectTimeout: 1_000,
          commandTimeout: 2_000,
          maxRetriesPerRequest: 1,
        },
      }),
    }),
  ],
  providers: [OutboxRepository, OutboxPublisher],
  exports: [OutboxPublisher, BullModule],
})
export class VideoOutboxModule {}
