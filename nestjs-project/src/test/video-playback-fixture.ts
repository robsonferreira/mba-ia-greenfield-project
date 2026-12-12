import { PutObjectCommand } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import request from 'supertest';
import type { PlaybackLinkDto } from '../videos/dto/playback-link.dto';
import { VideoProcessingAttempt } from '../videos/entities/video-processing-attempt.entity';
import { Video } from '../videos/entities/video.entity';
import { VIDEO_QUEUE_TOKEN } from '../videos/video-processing-message';
import { applyTestMigrations } from './guarded-test-migrations';
import { createStartUploadFixture } from './start-upload-fixture';

const exec = promisify(execFile);

export async function createVideoPlaybackFixture(linkSeconds: number) {
  const queueName = `video-playback-test-${randomUUID()}`;
  const fixture = await createStartUploadFixture({
    queueName,
    linkSeconds,
    internalPutUrls: true,
    pauseCompletionRecovery: true,
  });
  const queue = fixture.app.get<Queue>(getQueueToken(VIDEO_QUEUE_TOKEN));
  const readyIds: string[] = [];
  try {
    const runner = fixture.db.createQueryRunner();
    try {
      await applyTestMigrations(runner);
    } finally {
      await runner.release();
    }
    await queue.pause();
  } catch (error) {
    await fixture.close();
    throw error;
  }

  return {
    ...fixture,
    async seed(
      channelId: string,
      original: Buffer,
      playbackCopy?: Buffer,
      ready = true,
    ) {
      const id = randomUUID();
      const code = id.replaceAll('-', '').slice(0, 12);
      const prefix = `channels/${channelId}/videos/${id}/1`;
      const originalKey = `${prefix}/original`;
      const attemptId = randomUUID();
      const attemptPrefix = `${prefix}/attempts/${attemptId}/${randomUUID()}`;
      const playbackKey = playbackCopy
        ? `${attemptPrefix}/playback.mp4`
        : originalKey;
      const coverKey = `${attemptPrefix}/cover.jpg`;
      const put = async (
        key: string,
        body: Buffer,
        type?: string,
      ): Promise<void> => {
        await fixture.storage.client.send(
          new PutObjectCommand({
            Bucket: fixture.storage.bucket,
            Key: key,
            Body: body,
            ContentType: type,
          }),
        );
      };
      // An uploaded original may have a generic content type.
      await put(originalKey, original, 'application/octet-stream');
      if (playbackCopy) await put(playbackKey, playbackCopy, 'video/mp4');
      if (ready) await put(coverKey, Buffer.from('test cover'), 'image/jpeg');

      await fixture.db.transaction(async (tx) => {
        const videos = tx.getRepository(Video);
        await videos.insert({
          id,
          code,
          title: 'Reprodução progressiva',
          channel_id: channelId,
          state: 'processing',
          original_key: originalKey,
          original_bytes: String(original.length),
        });
        if (ready) {
          await tx.getRepository(VideoProcessingAttempt).insert({
            id: attemptId,
            video_id: id,
            version: 1,
            attempt_number: 1,
            status: 'ready',
            lease_expires_at: new Date(),
            work_directory: `attempt-${attemptId}-`,
            cover_key: coverKey,
            playback_key: playbackKey,
          });
          await videos.save({
            ...(await videos.findOneByOrFail({ id })),
            state: 'ready',
            cover_key: coverKey,
            playback_key: playbackKey,
            current_attempt_id: attemptId,
            duration_ms: '16000',
            metadata: { videoCodec: 'h264' },
          });
          readyIds.push(id);
        }
      });
      return {
        id,
        code,
        originalKey,
        playbackKey,
        playback: playbackCopy ?? original,
      };
    },
    http(
      method: 'get' | 'post',
      path: string,
      user?: { id: string; email: string },
    ) {
      const call = request(fixture.app.getHttpServer())[method](path);
      if (user) {
        const token = fixture.app
          .get(JwtService)
          .sign({ sub: user.id, email: user.email });
        call.set('Authorization', `Bearer ${token}`);
      }
      return call;
    },
    async close(): Promise<void> {
      try {
        await queue.obliterate({ force: true });
      } finally {
        try {
          await fixture.db.transaction(async (tx) => {
            for (const id of readyIds) {
              await tx
                .getRepository(Video)
                .update(id, { state: 'processing', current_attempt_id: null });
              await tx
                .getRepository(VideoProcessingAttempt)
                .delete({ video_id: id });
            }
          });
        } finally {
          await fixture.close();
        }
      }
    },
  };
}

export async function makePlaybackSamples() {
  const folder = await mkdtemp(join(tmpdir(), 'streamtube-si310-'));
  const original = join(folder, 'late-index.mp4');
  const ready = join(folder, 'faststart.mp4');
  try {
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=24',
      '-t',
      '16',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '12',
      '-sc_threshold',
      '0',
      '-b:v',
      '3M',
      '-minrate',
      '3M',
      '-maxrate',
      '3M',
      '-bufsize',
      '3M',
      '-x264-params',
      'nal-hrd=cbr',
      original,
    ]);
    await exec('ffmpeg', [
      '-v',
      'error',
      '-i',
      original,
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      ready,
    ]);
    return {
      original: await readFile(original),
      progressive: await readFile(ready),
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export async function waitForPlaybackExpiration(
  link: PlaybackLinkDto,
): Promise<void> {
  // Leave room for the storage server's whole-second timestamp comparison.
  await wait(Math.max(0, Date.parse(link.expiresAt) - Date.now()) + 1_050);
}
