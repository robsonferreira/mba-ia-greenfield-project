import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import videoConfig from '../../src/config/video.config';
import { MediaFiles } from '../../src/videos/media-files';
import { MediaProcessingService } from '../../src/videos/media-processing.service';
import { MediaTools } from '../../src/videos/media-tools';
import { VideoStorage } from '../../src/videos/video-storage';

const exec = promisify(execFile);
const LIMIT = 10_000_000_000;

@Module({
  imports: [ConfigModule.forFeature(videoConfig)],
  providers: [VideoStorage, MediaFiles, MediaTools, MediaProcessingService],
})
class MeasurementModule {}

async function main(): Promise<void> {
  const [mode, objectKey, size] = process.argv.slice(2);
  if (mode !== 'process')
    process.env.VIDEO_S3_BUCKET = `media-memory-${randomUUID()}`;
  const app = await NestFactory.createApplicationContext(MeasurementModule, {
    logger: false,
  });
  try {
    const worker = app.get(MediaProcessingService);
    if (mode === 'process') {
      const result = await worker.process({
        originalKey: objectKey,
        originalBytes: Number(size),
        attemptId: randomUUID(),
      });
      if (
        result.playbackKey !== objectKey ||
        result.metadata.durationMs !== 2_000
      ) {
        throw new Error('Unexpected result from worker');
      }
      console.log(
        JSON.stringify({
          bytes: Number(size),
          workerPeakRssKiB: process.resourceUsage().maxRSS,
          durationMs: result.metadata.durationMs,
        }),
      );
      return;
    }

    const config = videoConfig();
    const storage = app.get(VideoStorage);
    const files = app.get(MediaFiles);
    const request = { Bucket: storage.bucket };
    const directory = await mkdtemp(join(config.workDirectory, 'measurement-'));
    try {
      await storage.ensureBucket();
      const source = join(directory, 'sample.mp4');
      await exec('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=duration=2:size=160x90:rate=10',
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-movflags',
        '+faststart',
        source,
      ]);
      const smallSize = (await stat(source)).size;
      const signal = AbortSignal.timeout(20 * 60_000);
      await files.uploadPlayback('small.mp4', source, signal);
      await measure('small.mp4', smallSize);

      // A legal 64-bit free box keeps the same decoded content. The sparse
      // fixture becomes an actual 10 GB object when sent to MinIO.
      const file = await open(source, 'r+');
      try {
        const free = Buffer.alloc(16);
        free.writeUInt32BE(1);
        free.write('free', 4, 'ascii');
        free.writeBigUInt64BE(BigInt(LIMIT - smallSize), 8);
        await file.write(free, 0, free.length, smallSize);
        await file.truncate(LIMIT);
      } finally {
        await file.close();
      }
      await files.uploadPlayback('limit.mp4', source, signal);
      await rm(source);
      await measure('limit.mp4', LIMIT);
    } finally {
      try {
        const { Contents } = await storage.client.send(
          new ListObjectsV2Command(request),
        );
        if (Contents?.length) {
          await storage.client.send(
            new DeleteObjectsCommand({
              ...request,
              Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
            }),
          );
        }
        await storage.client.send(new DeleteBucketCommand(request));
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  } finally {
    await app.close();
  }
}

async function measure(key: string, bytes: number): Promise<void> {
  const { stdout } = await exec(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      __filename,
      'process',
      key,
      String(bytes),
    ],
    { timeout: 20 * 60_000, killSignal: 'SIGTERM' },
  );
  console.log(stdout.trim());
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
