import { execFileSync } from 'node:child_process';
import { access, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import videoConfig from '../config/video.config';
import { VideoMaintenanceService } from './video-maintenance.service';
import { VideoProcessor } from './video-processor';
import { VideoStorage } from './video-storage';
import { VideoWorkerModule } from './video-worker.module';

async function bootstrap(): Promise<void> {
  const readyPath = '/tmp/streamtube-video-ready';
  await rm(readyPath, { force: true });
  const config = videoConfig();
  const app = await NestFactory.createApplicationContext(
    VideoWorkerModule.register(config.queueName),
  );
  const processor = app.get(VideoProcessor);
  const maintenance = app.get(VideoMaintenanceService);
  const logger = new Logger('VideoWorker');
  try {
    await access(config.workDirectory, constants.W_OK);
    for (const binary of ['ffmpeg', 'ffprobe']) {
      logger.log(
        execFileSync(binary, ['-version'], { encoding: 'utf8' }).split('\n')[0],
      );
    }
    await app.get(VideoStorage).ensureBucket();
    await processor.worker.waitUntilReady();
    maintenance.start();
    void processor.worker.run().catch((error: unknown) => {
      logger.error(error);
      process.exitCode = 1;
      process.kill(process.pid, 'SIGTERM');
    });
    await writeFile(readyPath, '');
    const shutdown = async (): Promise<void> => {
      try {
        await rm(readyPath, { force: true });
      } finally {
        await app.close();
      }
    };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        void shutdown().catch((error: unknown) => {
          logger.error(error);
          process.exitCode = 1;
        });
      });
    }
  } catch (error) {
    await app.close();
    throw error;
  }
}

void bootstrap().catch((error: unknown) => {
  Logger.error(error, undefined, 'VideoWorker');
  process.exitCode = 1;
});
