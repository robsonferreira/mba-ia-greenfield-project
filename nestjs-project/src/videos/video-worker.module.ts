import { BullModule, getQueueToken, Processor } from '@nestjs/bullmq';
import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import { User } from '../users/entities/user.entity';
import { MediaFiles } from './media-files';
import { MediaProcessingService } from './media-processing.service';
import { MediaTools } from './media-tools';
import { ProcessingRepository } from './processing.repository';
import {
  PROCESSING_OPTIONS,
  PROCESSING_POLICY,
  PROCESSING_QUEUE,
  type ProcessingPolicy,
} from './processing-state';
import { VideoMaintenanceService } from './video-maintenance.service';
import { VideoProcessor } from './video-processor';
import { VideoInfraModule } from './video-infra.module';
import { VideoPersistenceModule } from './video-persistence.module';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule.forFeature(databaseConfig)],
      inject: [databaseConfig.KEY],
      useFactory: (config: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres',
        host: config.host,
        port: config.port,
        username: config.username,
        password: config.password,
        database: config.name,
        entities: [Channel, User],
        autoLoadEntities: true,
        synchronize: false,
      }),
    }),
    VideoInfraModule,
    VideoPersistenceModule,
  ],
  providers: [
    MediaFiles,
    MediaProcessingService,
    MediaTools,
    ProcessingRepository,
    VideoMaintenanceService,
  ],
})
export class VideoWorkerModule {
  static register(
    queue: string,
    policy: ProcessingPolicy = PROCESSING_POLICY,
  ): DynamicModule {
    @Processor(queue, {
      autorun: false,
      concurrency: 1,
      lockDuration: policy.lockMs,
      stalledInterval: policy.stalledMs,
      maxStalledCount: policy.maxStalledCount,
    })
    class QueueConsumer extends VideoProcessor {}

    return {
      module: VideoWorkerModule,
      imports: [BullModule.registerQueue({ name: queue })],
      providers: [
        { provide: VideoProcessor, useClass: QueueConsumer },
        { provide: PROCESSING_OPTIONS, useValue: policy },
        { provide: PROCESSING_QUEUE, useExisting: getQueueToken(queue) },
      ],
    };
  }
}
