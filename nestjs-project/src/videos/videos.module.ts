import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { VideoPersistenceModule } from './video-persistence.module';
import { VideoInfraModule } from './video-infra.module';
import { VideoCode } from './video-code';
import { StartUploadService } from './start-upload.service';
import { VideosController } from './videos.controller';
import { CompleteUploadService } from './complete-upload.service';
import { UploadPartsService } from './upload-parts.service';
import { OwnedVideoRepository } from './owned-video.repository';
import { VideoAccessService } from './video-access.service';
import { VideoStatusService } from './video-status.service';
import { VideoOutboxModule } from './video-outbox.module';

@Module({
  imports: [
    ChannelsModule,
    VideoPersistenceModule,
    VideoInfraModule,
    VideoOutboxModule,
  ],
  controllers: [VideosController],
  providers: [
    VideoCode,
    StartUploadService,
    UploadPartsService,
    CompleteUploadService,
    VideoStatusService,
    OwnedVideoRepository,
    VideoAccessService,
  ],
})
export class VideosModule {}
