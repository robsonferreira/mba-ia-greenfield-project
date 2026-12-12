import {
  AbortMultipartUploadCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { AppModule } from '../app.module';
import { Channel } from '../channels/entities/channel.entity';
import { DomainExceptionFilter } from '../common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../common/filters/validation-exception.filter';
import videoConfig from '../config/video.config';
import { User } from '../users/entities/user.entity';
import { VideoUpload } from '../videos/entities/video-upload.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoOutbox } from '../videos/entities/video-outbox.entity';
import { CompleteUploadService } from '../videos/complete-upload.service';
import { OutboxPublisher } from '../videos/outbox-publisher';
import { VideoStorage } from '../videos/video-storage';
import { assertDisposableDatabase } from './guarded-test-migrations';
import { createControlChannel } from './video-test-database';

export async function createStartUploadFixture(
  options: {
    internalPutUrls?: boolean;
    linkSeconds?: number;
    maxBytes?: number;
    pauseCompletionRecovery?: boolean;
    redisHost?: string;
    queueName?: string;
  } = {},
) {
  if (process.env.DB_NAME !== 'streamtube_setup_test') {
    throw new Error('Start upload tests require streamtube_setup_test');
  }
  const config = videoConfig();
  const bucket = `start-upload-test-${randomUUID()}`;
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OutboxPublisher)
    .useValue({})
    .overrideProvider(videoConfig.KEY)
    .useValue({
      ...config,
      maxBytes: options.maxBytes ?? config.maxBytes,
      queueName: options.queueName ?? config.queueName,
      redis: { ...config.redis, host: options.redisHost ?? config.redis.host },
      linkSeconds: options.linkSeconds ?? config.linkSeconds,
      storage: {
        ...config.storage,
        bucket,
        publicEndpoint: options.internalPutUrls
          ? config.storage.endpoint
          : config.storage.publicEndpoint,
      },
    })
    .compile();
  const app: INestApplication<App> = fixture.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  const db = app.get(DataSource);
  const storage = app.get(VideoStorage);
  const runner = db.createQueryRunner();
  try {
    try {
      await assertDisposableDatabase(runner);
    } finally {
      await runner.release();
    }
    await storage.ensureBucket();
    if (options.pauseCompletionRecovery) {
      // This fixture observes recovery. A separate API process runs the real reconciler.
      app.get(CompleteUploadService).onApplicationBootstrap = () => undefined;
    }
    await app.init();
  } catch (error) {
    await app.close();
    throw error;
  }

  const channels: Channel[] = [];
  return {
    app,
    db,
    storage,
    async owner() {
      const channel = await createControlChannel(db.manager);
      const user = await db
        .getRepository(User)
        .findOneByOrFail({ id: channel.user_id });
      channels.push(channel);
      return { channel, user };
    },
    async multipartIds(key?: string): Promise<string[]> {
      const { Uploads } = await storage.client.send(
        new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: key }),
      );
      return (Uploads ?? []).flatMap((upload) =>
        upload.UploadId && (!key || key === upload.Key)
          ? [upload.UploadId]
          : [],
      );
    },
    async close(): Promise<void> {
      try {
        const { Uploads } = await storage.client.send(
          new ListMultipartUploadsCommand({ Bucket: bucket }),
        );
        for (const upload of Uploads ?? []) {
          await storage.client.send(
            new AbortMultipartUploadCommand({
              Bucket: bucket,
              Key: upload.Key,
              UploadId: upload.UploadId,
            }),
          );
        }
        const objects = await storage.client.send(
          new ListObjectsV2Command({ Bucket: bucket }),
        );
        for (const { Key } of objects.Contents ?? []) {
          await storage.client.send(
            new DeleteObjectCommand({ Bucket: bucket, Key }),
          );
        }
        await storage.client.send(new DeleteBucketCommand({ Bucket: bucket }));
      } finally {
        try {
          if (channels.length) {
            await db.transaction(async (tx) => {
              const ids = channels.map(({ id }) => id);
              const videos = tx.getRepository(Video);
              const videoIds = (
                await videos.findBy({ channel_id: In(ids) })
              ).map(({ id }) => id);
              if (videoIds.length) {
                await tx
                  .getRepository(VideoOutbox)
                  .delete({ video_id: In(videoIds) });
              }
              await tx
                .getRepository(VideoUpload)
                .delete({ channel_id: In(ids) });
              await videos.delete({ channel_id: In(ids) });
              await tx.getRepository(Channel).delete(ids);
              await tx
                .getRepository(User)
                .delete(channels.map(({ user_id }) => user_id));
            });
          }
        } finally {
          await app.close();
        }
      }
    },
  };
}

export function forcePublicCodeCollision() {
  // Distinct between test runs while forcing an identical first draw per pair.
  const first = randomUUID().replaceAll('-', '').slice(0, 12);
  const second = randomUUID().replaceAll('-', '').slice(0, 12);
  let arrived = 0;
  let release!: () => void;
  const bothArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    first,
    second,
    async next(): Promise<string> {
      arrived++;
      if (arrived > 2) return second;
      if (arrived === 2) release();
      await bothArrived;
      return first;
    },
  };
}
