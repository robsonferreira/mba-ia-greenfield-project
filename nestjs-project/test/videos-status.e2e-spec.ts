import { PutObjectCommand } from '@aws-sdk/client-s3';
import { JwtService } from '@nestjs/jwt';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import videoConfig from '../src/config/video.config';
import { applyTestMigrations } from '../src/test/guarded-test-migrations';
import { createStartUploadFixture } from '../src/test/start-upload-fixture';
import { VideoOutbox } from '../src/videos/entities/video-outbox.entity';
import { VideoProcessingAttempt } from '../src/videos/entities/video-processing-attempt.entity';
import { Video, type VideoState } from '../src/videos/entities/video.entity';

const publicMetadata = {
  format: 'mp4',
  durationMs: 2_000,
  width: 320,
  height: 180,
  videoCodec: 'h264',
  audioCodec: null,
};

const error = {
  code: 'UNSUPPORTED_FORMAT',
  message: 'Use vídeo H.264 com áudio AAC ou sem áudio.',
};

function publicCode(): string {
  return randomUUID().replaceAll('-', '').slice(0, 12);
}

describe('videos-status', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;
  let queue: Queue;
  const readyVideos: string[] = [];

  beforeAll(async () => {
    const queueName = `videos-status-test-${randomUUID()}`;
    fixture = await createStartUploadFixture({
      queueName,
      pauseCompletionRecovery: true,
    });
    const runner = fixture.db.createQueryRunner();
    try {
      await applyTestMigrations(runner);
    } finally {
      await runner.release();
    }
    queue = new Queue(queueName, { connection: videoConfig().redis });
    await queue.waitUntilReady();
    await queue.pause();
  });

  afterAll(async () => {
    try {
      if (queue) {
        try {
          await queue.obliterate({ force: true });
        } finally {
          await queue.close();
        }
      }
    } finally {
      if (fixture) {
        try {
          await fixture.db.transaction(async (tx) => {
            for (const id of readyVideos) {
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
    }
  });

  async function seed(channelId: string, state: VideoState): Promise<Video> {
    const id = randomUUID();
    const code = publicCode();
    const title = `Aula ${state}`;
    const prefix = `channels/${channelId}/videos/${id}/1`;
    const original = Buffer.from('Original de teste');

    if (state !== 'draft') {
      await putObject(`${prefix}/original`, original);
    }

    return await fixture.db.transaction(async (tx) => {
      const videos = tx.getRepository(Video);
      const accepted = state !== 'draft';
      await videos.insert({
        id,
        code,
        title,
        channel_id: channelId,
        state: state === 'ready' ? 'processing' : state,
        original_key: accepted ? `${prefix}/original` : null,
        original_bytes: accepted ? String(original.length) : null,
        error_code: state === 'error' ? error.code : null,
        error_message: state === 'error' ? error.message : null,
      });
      if (state === 'ready') {
        const attemptId = randomUUID();
        const coverKey = `${prefix}/attempts/${attemptId}/cover.jpg`;
        const playbackKey = `${prefix}/original`;
        await putObject(coverKey, Buffer.from('Capa de teste'));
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
        const withMetadata = await videos.save({
          ...(await videos.findOneByOrFail({ id })),
          state: 'ready',
          cover_key: coverKey,
          playback_key: playbackKey,
          duration_ms: String(publicMetadata.durationMs),
          current_attempt_id: attemptId,
          metadata: {
            ...publicMetadata,
            partialPlayback: {
              objectKey: `${prefix}/original`,
              totalBytes: original.length,
              prefixBytes: 10,
              outcome: 'frame_decoded',
            },
          },
        });
        readyVideos.push(id);
        return withMetadata;
      }
      return await videos.findOneByOrFail({ id });
    });
  }

  async function putObject(key: string, body: Buffer): Promise<void> {
    await fixture.storage.client.send(
      new PutObjectCommand({
        Bucket: fixture.storage.bucket,
        Key: key,
        Body: body,
      }),
    );
  }

  function get(path: string, user?: { id: string; email: string }) {
    const call = request(fixture.app.getHttpServer()).get(path);
    if (user) {
      const token = fixture.app
        .get(JwtService)
        .sign({ sub: user.id, email: user.email });
      call.set('Authorization', `Bearer ${token}`);
    }
    return call;
  }

  async function persisted(video: Video) {
    return {
      video: await fixture.db
        .getRepository(Video)
        .findOneByOrFail({ id: video.id }),
      events: await fixture.db
        .getRepository(VideoOutbox)
        .countBy({ video_id: video.id, version: video.version }),
      jobs: await queue.getJobCounts(),
    };
  }

  it('consultar-rascunho-e-repetir-sem-efeitos', async () => {
    const { channel, user } = await fixture.owner();
    const draft = await seed(channel.id, 'draft');
    const path = `/videos/${draft.code}`;
    const before = await persisted(draft);

    const first = await get(path, user).expect(200);
    const second = await get(path, user).expect(200);

    expect(first.body).toEqual({
      code: draft.code,
      title: draft.title,
      state: 'draft',
    });
    expect(second.body).toEqual(first.body);
    expect(await persisted(draft)).toEqual(before);
    expect(before.events).toBe(0);
    expect(Object.values(before.jobs).every((count) => count === 0)).toBe(true);
  });

  it('consultar-quatro-estados-pelo-endereco-permanente', async () => {
    const { channel, user } = await fixture.owner();
    const draft = await seed(channel.id, 'draft');
    const processing = await seed(channel.id, 'processing');
    const ready = await seed(channel.id, 'ready');
    const failed = await seed(channel.id, 'error');
    const readyPath = `/videos/${ready.code}`;
    const readySummary = {
      code: ready.code,
      title: ready.title,
      state: 'ready',
      durationMs: publicMetadata.durationMs,
      metadata: publicMetadata,
      playbackLinksPath: `${readyPath}/playback-links`,
      downloadLinksPath: `${readyPath}/download-links`,
    };

    for (const video of [draft, processing, ready, failed]) {
      const result = await get(`/videos/${video.code}`, user).expect(200);
      const base = { code: video.code, title: video.title, state: video.state };
      const expected =
        video.state === 'ready'
          ? readySummary
          : video.state === 'error'
            ? { ...base, error }
            : base;
      expect(result.body).toEqual(expected);
    }

    const title = 'Título atualizado';
    await fixture.db.getRepository(Video).update(ready.id, { title });
    const sameAddress = await get(readyPath, user).expect(200);
    expect(sameAddress.body).toEqual({ ...readySummary, title });
  });

  it('consultar-com-outra-conta', async () => {
    const { channel } = await fixture.owner();
    const { user: other } = await fixture.owner();
    const draft = await seed(channel.id, 'draft');
    const path = `/videos/${draft.code}`;
    const unknownCode = publicCode();
    expect(
      await fixture.db.getRepository(Video).existsBy({ code: unknownCode }),
    ).toBe(false);

    const forbidden = await get(path, other).expect(404);
    const missing = await get(`/videos/${unknownCode}`, other).expect(404);

    expect(forbidden.body).toEqual({
      statusCode: 404,
      error: 'VIDEO_NOT_FOUND',
      message: 'Vídeo não encontrado.',
    });
    expect(missing.body).toEqual(forbidden.body);
    await get(path).expect(401);
  });
});
