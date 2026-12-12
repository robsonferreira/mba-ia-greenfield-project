import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VideoProcessingAttempt } from './entities/video-processing-attempt.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Video,
      VideoUpload,
      VideoOutbox,
      VideoProcessingAttempt,
    ]),
  ],
  exports: [TypeOrmModule],
})
export class VideoPersistenceModule {}
