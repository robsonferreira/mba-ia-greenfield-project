import { Test } from '@nestjs/testing';
import {
  getDataSourceToken,
  getRepositoryToken,
  TypeOrmModule,
} from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { Video } from './entities/video.entity';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VideoProcessingAttempt } from './entities/video-processing-attempt.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { VideosModule } from './videos.module';

describe('VideosModule', () => {
  it('compiles with the existing channel repository and all video repositories', async () => {
    const getRepository = jest.fn((target: unknown) => ({ target }));
    const module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({ type: 'postgres', synchronize: false }),
        VideosModule,
      ],
    })
      .overrideProvider(getDataSourceToken())
      .useValue({
        entityMetadatas: [],
        options: { type: 'postgres' },
        getRepository,
      })
      .compile();
    try {
      for (const entity of [
        Channel,
        Video,
        VideoUpload,
        VideoOutbox,
        VideoProcessingAttempt,
      ]) {
        expect(module.get<object>(getRepositoryToken(entity))).toEqual({
          target: entity,
        });
      }
    } finally {
      await module.close();
    }
  });
});
