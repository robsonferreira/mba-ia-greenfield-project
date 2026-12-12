import { randomUUID } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import { CreateUsersAndChannels1775687773260 } from '../database/migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from '../database/migrations/1777579850478-CreateAuthTokens';
import { CreateVideos1797071108785 } from '../database/migrations/1797071108785-CreateVideos';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoUpload } from '../videos/entities/video-upload.entity';
import { VideoOutbox } from '../videos/entities/video-outbox.entity';
import { VideoProcessingAttempt } from '../videos/entities/video-processing-attempt.entity';
import { createTestDataSource } from './create-test-data-source';

export const VIDEO_MIGRATION = 'CreateVideos1797071108785';
export const VIDEO_TABLES = [
  'video_outbox',
  'video_processing_attempts',
  'video_uploads',
  'videos',
];

export function createVideoTestDataSource(): DataSource {
  if (process.env.DB_DATABASE !== 'streamtube_setup_test') {
    throw new Error('Video integration tests require streamtube_setup_test');
  }
  return createTestDataSource(
    [User, Channel, Video, VideoUpload, VideoOutbox, VideoProcessingAttempt],
    {
      synchronize: false,
      migrations: [
        CreateUsersAndChannels1775687773260,
        CreateAuthTokens1777579850478,
        CreateVideos1797071108785,
      ],
    },
  );
}

export async function createControlChannel(
  manager: EntityManager,
): Promise<Channel> {
  const suffix = randomUUID();
  return await manager.transaction(async (transaction) => {
    const user = await transaction.getRepository(User).save({
      email: `${suffix}@example.test`,
      password: 'unused-fixture-password',
    });
    return await transaction.getRepository(Channel).save({
      name: 'Control channel',
      nickname: suffix,
      user_id: user.id,
    });
  });
}
