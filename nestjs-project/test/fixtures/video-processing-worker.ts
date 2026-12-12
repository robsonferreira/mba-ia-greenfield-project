import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import videoConfig from '../../src/config/video.config';
import { MediaFiles } from '../../src/videos/media-files';
import { MediaTools } from '../../src/videos/media-tools';
import { ProcessingRepository } from '../../src/videos/processing.repository';
import { PROCESSING_POLICY } from '../../src/videos/processing-state';
import { VideoMaintenanceService } from '../../src/videos/video-maintenance.service';
import { VideoProcessor } from '../../src/videos/video-processor';
import { VideoWorkerModule } from '../../src/videos/video-worker.module';
import { assertDisposableDatabase } from '../../src/test/guarded-test-migrations';
import { join } from 'node:path';

async function checkpoint(stage: string, coverKey: string): Promise<void> {
  await new Promise<void>((resolve) => {
    process.once('message', () => resolve());
    process.send?.({ stage, coverKey });
  });
}

async function main(): Promise<void> {
  const config = videoConfig();
  if (
    process.env.DB_NAME !== 'streamtube_setup_test' ||
    !config.queueName.startsWith('worker-si038-') ||
    !config.storage.bucket.startsWith('worker-si038-')
  )
    throw new Error('Worker fault injection requires disposable resources');
  const mode = process.argv[2];
  const options = {
    ...PROCESSING_POLICY,
    retryMs: 800,
    maintenanceMs: 150,
    leaseMs: 1_200,
    heartbeatMs: 250,
    lockMs: 1_200,
    stalledMs: 450,
    maxStalledCount:
      mode === 'terminal-recovery' ? 0 : PROCESSING_POLICY.maxStalledCount,
  };
  const app = await NestFactory.createApplicationContext(
    VideoWorkerModule.register(config.queueName, options),
    {
      logger: ['error'],
    },
  );
  const runner = app.get(DataSource).createQueryRunner();
  try {
    await assertDisposableDatabase(runner);
  } finally {
    await runner.release();
  }

  const processor = app.get(VideoProcessor);
  const maintenance = app.get(VideoMaintenanceService);
  if (mode === 'after-cover') {
    const media = app.get(MediaFiles);
    const uploadCover = media.uploadCover.bind(
      media,
    ) as MediaFiles['uploadCover'];
    media.uploadCover = async (key, frame, signal) => {
      await uploadCover(key, frame, signal);
      await checkpoint(mode, key);
    };
  } else if (mode === 'after-commit') {
    const repository = app.get(ProcessingRepository);
    const complete = repository.complete.bind(
      repository,
    ) as ProcessingRepository['complete'];
    repository.complete = async (attempt, result) => {
      const saved = await complete(attempt, result);
      if (saved) await checkpoint(mode, result.coverKey);
      return saved;
    };
  } else if (mode === 'before-cleanup') {
    const repository = app.get(ProcessingRepository);
    const unreferenced = repository.unreferenced.bind(
      repository,
    ) as ProcessingRepository['unreferenced'];
    repository.unreferenced = async (keys) => {
      const unused = await unreferenced(keys);
      const cover = unused.find((key) => key.endsWith('/cover.jpg'));
      if (cover) await checkpoint(mode, cover);
      return unused;
    };
  } else if (mode === 'remux-failure') {
    const tools = app.get(MediaTools);
    const remux = tools.remux.bind(tools) as MediaTools['remux'];
    tools.remux = async (source, destination, tracks, signal) => {
      await remux(
        source,
        join(destination, 'cannot-write.mp4'),
        tracks,
        signal,
      );
    };
  }

  await processor.worker.waitUntilReady();
  process.once('SIGTERM', () => {
    void maintenance
      .onModuleDestroy()
      .then(() => processor.worker.close())
      .then(() => app.close())
      .then(() => {
        if (process.connected) process.disconnect();
      })
      .catch((error: unknown) => {
        console.error(error);
        process.exit(1);
      });
  });
  maintenance.start();
  process.send?.({ stage: 'running', database: 'streamtube_setup_test' });
  await processor.worker.run();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
