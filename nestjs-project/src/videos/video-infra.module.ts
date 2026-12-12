import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import videoConfig from '../config/video.config';
import { VideoStorage } from './video-storage';

@Module({
  imports: [
    ConfigModule.forFeature(videoConfig),
    BullModule.forRootAsync({
      imports: [ConfigModule.forFeature(videoConfig)],
      inject: [videoConfig.KEY],
      useFactory: (config: ConfigType<typeof videoConfig>) => ({
        connection: config.redis,
      }),
    }),
  ],
  providers: [VideoStorage],
  exports: [VideoStorage, BullModule, ConfigModule],
})
export class VideoInfraModule {}
