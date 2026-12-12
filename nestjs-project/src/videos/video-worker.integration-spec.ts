import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { execFile, fork, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import videoConfig from '../config/video.config';
import { applyTestMigrations } from '../test/guarded-test-migrations';
import {
  createControlChannel,
  createVideoTestDataSource,
} from '../test/video-test-database';
import { User } from '../users/entities/user.entity';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VideoProcessingAttempt } from './entities/video-processing-attempt.entity';
import { Video } from './entities/video.entity';
import { PLAYBACK_PREFIX_BYTES, type MediaMetadata } from './media-policy';
import { ProcessingRepository } from './processing.repository';
import {
  attemptDirectoryPrefix,
  PROCESSING_OPTIONS,
  PROCESSING_POLICY,
} from './processing-state';
import {
  VIDEO_PROCESS_EVENT,
  type VideoProcessingMessage,
} from './video-processing-message';
import { VideoStorage } from './video-storage';

const exec = promisify(execFile);
const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
type Checkpoint = { stage: string; coverKey?: string; database?: string };

async function eventually<T>(
  read: () => Promise<T>,
  condition: (value: T) => boolean,
  description: string,
): Promise<T> {
  const until = Date.now() + 12_000;
  let value = await read();
  while (!condition(value) && Date.now() < until) {
    await wait(40);
    value = await read();
  }
  if (!condition(value))
    throw new Error(
      `Timed out waiting for ${description}. Last value: ${JSON.stringify(value)}`,
    );
  return value;
}

describe('Video worker handoff and recovery (Docker)', () => {
  const isolation = `worker-si038-${randomUUID()}`;
  const children = new Set<ChildProcess>();
  const ids: string[] = [];
  let db: DataSource;
  let module: TestingModule;
  let storage: VideoStorage;
  let queue: Queue<VideoProcessingMessage>;
  let repository: ProcessingRepository;
  let channel: Channel;
  let workDirectory: string;
  let directory: string;
  let sample: Buffer;
  let started = false;

  beforeAll(async () => {
    const config = videoConfig();
    db = await createVideoTestDataSource().initialize();
    const runner = db.createQueryRunner();
    try {
      await applyTestMigrations(runner);
    } finally {
      await runner.release();
    }
    channel = await createControlChannel(db.manager);
    directory = await mkdtemp(join(tmpdir(), 'streamtube-si038-'));
    workDirectory = directory;
    module = await Test.createTestingModule({
      providers: [
        VideoStorage,
        ProcessingRepository,
        { provide: DataSource, useValue: db },
        { provide: PROCESSING_OPTIONS, useValue: PROCESSING_POLICY },
        {
          provide: videoConfig.KEY,
          useValue: {
            ...config,
            storage: { ...config.storage, bucket: isolation },
          },
        },
      ],
    }).compile();
    storage = module.get(VideoStorage);
    repository = module.get(ProcessingRepository);
    queue = new Queue(isolation, { connection: config.redis });
    await storage.ensureBucket();
    started = true;
    await queue.waitUntilReady();
    const path = join(directory, 'sample.mp4');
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
      '1',
      path,
    ]);
    // Keep mdat and its offsets unchanged. Put the moov beyond the entire proof window.
    const video = await readFile(path);
    const moov = video.indexOf('moov') - 4;
    if (moov <= 0) throw new Error('Test sample has no moov');
    const free = Buffer.alloc(PLAYBACK_PREFIX_BYTES);
    free.writeUInt32BE(free.length);
    free.write('free', 4, 'ascii');
    sample = Buffer.concat([
      video.subarray(0, moov),
      free,
      video.subarray(moov),
    ]);
    await rm(path);
  }, 30_000);

  async function stop(
    child: ChildProcess,
    signal: NodeJS.Signals,
  ): Promise<NodeJS.Signals | null> {
    if (child.exitCode !== null || child.signalCode !== null)
      return child.signalCode;
    const exit = new Promise<NodeJS.Signals | null>((resolveExit) => {
      child.once('exit', (_code, actualSignal) => resolveExit(actualSignal));
    });
    child.kill(signal);
    const deadline = new AbortController();
    try {
      return await Promise.race([
        exit,
        wait(4_000, null, { signal: deadline.signal }).then(async () => {
          child.kill('SIGKILL');
          return await exit;
        }),
      ]);
    } finally {
      deadline.abort();
    }
  }

  afterEach(async () => {
    for (const child of children) await stop(child, 'SIGTERM');
    children.clear();
  }, 20_000);

  afterAll(async () => {
    try {
      if (queue) {
        await queue.obliterate({ force: true });
        await queue.close();
      }
      if (started) {
        const target = { Bucket: storage.bucket };
        const { Contents } = await storage.client.send(
          new ListObjectsV2Command(target),
        );
        if (Contents?.length)
          await storage.client.send(
            new DeleteObjectsCommand({
              ...target,
              Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
            }),
          );
        await storage.client.send(new DeleteBucketCommand(target));
      }
    } finally {
      await module?.close();
      if (db?.isInitialized) {
        try {
          await db.transaction(async (tx) => {
            for (const id of ids) {
              await tx
                .getRepository(Video)
                .update(id, { current_attempt_id: null, state: 'draft' });
              await tx.getRepository(VideoOutbox).delete({ video_id: id });
              await tx
                .getRepository(VideoProcessingAttempt)
                .delete({ video_id: id });
              await tx.getRepository(Video).delete(id);
            }
            if (channel) {
              await tx.getRepository(Channel).delete(channel.id);
              await tx.getRepository(User).delete(channel.user_id);
            }
          });
        } finally {
          await db.destroy();
        }
      }
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }, 25_000);

  function worker(mode = 'normal') {
    const child = fork(
      resolve('test/fixtures/video-processing-worker.ts'),
      [mode],
      {
        execArgv: ['-r', 'ts-node/register/transpile-only'],
        env: {
          ...process.env,
          DB_NAME: 'streamtube_setup_test',
          VIDEO_QUEUE_NAME: isolation,
          VIDEO_S3_BUCKET: isolation,
          VIDEO_WORK_DIR: workDirectory,
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    children.add(child);
    const checkpoints: Checkpoint[] = [];
    let diagnostics = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      diagnostics += chunk.toString();
    });
    child.on('message', (data: Checkpoint) => {
      checkpoints.push(data);
    });
    return {
      child,
      async at(stage: string): Promise<Checkpoint> {
        const value = await eventually(
          () =>
            Promise.resolve({
              match: checkpoints.find((item) => item.stage === stage),
              exited: child.exitCode !== null || child.signalCode !== null,
              diagnostics,
            }),
          (value) => !!value.match || value.exited,
          stage,
        );
        if (!value.match)
          throw new Error(
            `Worker exited awaiting ${stage}: ${value.diagnostics}`,
          );
        return value.match;
      },
    };
  }

  async function enqueue(body = sample, publish = true) {
    const id = randomUUID();
    ids.push(id);
    const key = `channels/${channel.id}/videos/${id}/1/original`;
    await storage.client.send(
      new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: body }),
    );
    const eventId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.getRepository(Video).insert({
        id,
        channel_id: channel.id,
        title: 'Worker fixture',
        code: id,
        state: 'processing',
        original_key: key,
        original_bytes: String(body.length),
      });
      await tx.getRepository(VideoOutbox).insert({
        id: eventId,
        video_id: id,
        version: 1,
        type: VIDEO_PROCESS_EVENT,
        sent_at: new Date(),
      });
    });
    const message: VideoProcessingMessage = {
      type: VIDEO_PROCESS_EVENT,
      eventId,
      videoId: id,
      version: 1,
    };
    if (publish)
      await queue.add(message.type, message, {
        jobId: eventId,
        removeOnComplete: false,
        removeOnFail: false,
      });
    return { id, key, message };
  }

  const video = async (id: string): Promise<Video> =>
    await db.getRepository(Video).findOneByOrFail({ id });
  const attempts = async (id: string): Promise<VideoProcessingAttempt[]> =>
    await db
      .getRepository(VideoProcessingAttempt)
      .find({ where: { video_id: id }, order: { attempt_number: 'ASC' } });
  const jobState = async (eventId: string): Promise<string> =>
    await queue.getJobState(eventId);
  const objectHash = async (key: string): Promise<string> => {
    const { Body } = await storage.client.send(
      new GetObjectCommand({ Bucket: storage.bucket, Key: key }),
    );
    if (!Body) throw new Error('Expected object content');
    return sha256(await Body.transformToByteArray());
  };

  async function snapshot(id: string) {
    const value = await video(id);
    if (value.state !== 'ready' || !value.cover_key)
      throw new Error('Expected ready video');
    return {
      cover: value.cover_key,
      hash: await objectHash(value.cover_key),
      playback: value.playback_key,
      duration: value.duration_ms,
      metadata: value.metadata,
      attempt: value.current_attempt_id,
    };
  }

  it('takes over a killed worker, fences its stale commit and removes only abandoned resources', async () => {
    const { id, key, message } = await enqueue();
    const first = worker('after-cover');
    expect(await first.at('running')).toMatchObject({
      database: 'streamtube_setup_test',
    });
    const { coverKey } = await first.at('after-cover');
    if (!coverKey) throw new Error('Expected checkpoint cover');
    const [old] = await attempts(id);
    const oldTemp = (await readdir(workDirectory)).find((name) =>
      name.startsWith(attemptDirectoryPrefix(old.id)),
    );
    expect(oldTemp).toBeDefined();
    expect(await storage.objectSize(coverKey)).toBeGreaterThan(0);
    expect(await video(id)).toMatchObject({
      state: 'processing',
      cover_key: null,
    });
    expect(await repository.claim(message)).toMatchObject({ kind: 'wait' });
    const renewed = await eventually(
      () => attempts(id),
      ([current]) => current.lease_expires_at > old.lease_expires_at,
      'database heartbeat during a live attempt',
    );
    expect(renewed[0].status).toBe('active');
    expect(await stop(first.child, 'SIGKILL')).toBe('SIGKILL');
    expect(await video(id)).toMatchObject({
      state: 'processing',
      current_attempt_id: old.id,
      cover_key: null,
    });

    const replacement = worker('before-cleanup');
    await replacement.at('running');
    await eventually(
      () => video(id),
      (value) => value.state === 'ready',
      'a replacement to commit',
    );
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'completed',
      'queue confirmation',
    );
    const stable = await snapshot(id);
    expect(stable.cover).not.toBe(coverKey);
    expect(stable.duration).toBe('2000');
    expect(await repository.renew(old)).toBe(false);
    expect(
      await repository.complete(old, {
        coverKey,
        playbackKey: key,
        originalSha256: sha256(sample),
        metadata: {
          ...(stable.metadata as unknown as MediaMetadata),
          durationMs: 100,
        },
      }),
    ).toBe(false);
    expect(
      await repository.unreferenced([coverKey, stable.cover, key]),
    ).toEqual([coverKey]);
    expect(await replacement.at('before-cleanup')).toMatchObject({ coverKey });
    expect(await storage.objectSize(coverKey)).toBeGreaterThan(0);
    const [abandoned] = await attempts(id);
    expect(abandoned.status).toBe('abandoned');
    replacement.child.send({ resume: true });
    const job = await queue.getJob(message.eventId);
    if (!job) throw new Error('Expected retained job');
    await job.retry('completed');
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'completed',
      'duplicate delivery completion',
    );
    await eventually(
      () => storage.objectSize(coverKey),
      (size) => size === null,
      'orphan cover removal',
    );
    await eventually(
      () => readdir(workDirectory),
      (names) => !names.includes(oldTemp ?? ''),
      'orphan work directory removal',
    );
    expect(await snapshot(id)).toEqual(stable);
    expect(await objectHash(key)).toBe(sha256(sample));
    expect(await storage.objectSize(stable.playback!)).toBeGreaterThan(0);
    console.info('recovered-before-commit', {
      retired: old.id,
      active: stable.attempt,
      cover: stable.cover,
      sha256: stable.hash,
      duration: stable.duration,
    });
  }, 35_000);

  it('keeps ready unchanged when the original worker dies before queue acknowledgement', async () => {
    const { id, message } = await enqueue();
    const first = worker('after-commit');
    await first.at('running');
    await first.at('after-commit');
    const stable = await snapshot(id);
    expect(await jobState(message.eventId)).toBe('active');
    expect(await stop(first.child, 'SIGKILL')).toBe('SIGKILL');
    const replacement = worker();
    await replacement.at('running');
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'completed',
      'redelivery after ready',
    );
    expect(await snapshot(id)).toEqual(stable);
    expect(await attempts(id)).toHaveLength(1);
    console.info('recovered-after-commit', {
      attempt: stable.attempt,
      cover: stable.cover,
      sha256: stable.hash,
      duration: stable.duration,
    });
  }, 30_000);

  it('keeps processing across a temporary remux failure and publishes a successful copy', async () => {
    const { id, key, message } = await enqueue();
    const broken = worker('remux-failure');
    await broken.at('running');
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'delayed',
      'scheduled retry',
    );
    expect(await video(id)).toMatchObject({
      state: 'processing',
      error_code: null,
    });
    expect(await attempts(id)).toMatchObject([
      { status: 'retry', attempt_number: 1 },
    ]);
    await stop(broken.child, 'SIGTERM');
    const replacement = worker();
    await replacement.at('running');
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'completed',
      'remux retry to succeed',
    );
    const result = await snapshot(id);
    expect(result.playback).not.toBe(key);
    expect(await attempts(id)).toMatchObject([
      { status: 'retry' },
      { status: 'ready' },
    ]);
  }, 30_000);

  it('records an understandable permanent error and reconciles a missing job', async () => {
    const { id, message } = await enqueue(Buffer.from('not media'), false);
    const consumer = worker();
    await consumer.at('running');
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'failed',
      'missing job recovery and definitive failure',
    );
    expect(await video(id)).toMatchObject({
      state: 'error',
      error_code: 'INVALID_MEDIA',
      error_message: expect.any(String) as string,
    });
    expect(await attempts(id)).toHaveLength(1);
  }, 30_000);

  it('gives a final outcome after a worker dies on the last attempt', async () => {
    const { id, message } = await enqueue();
    const broken = worker('remux-failure');
    await broken.at('running');
    await eventually(
      () => attempts(id),
      (rows) => rows.length === 2 && rows[1].status === 'retry',
      'two transient failures',
    );
    expect((await video(id)).state).toBe('processing');
    await stop(broken.child, 'SIGTERM');

    const last = worker('after-cover');
    await last.at('running');
    await last.at('after-cover');
    expect(await attempts(id)).toMatchObject([
      { status: 'retry' },
      { status: 'retry' },
      { status: 'active', attempt_number: 3 },
    ]);
    expect(await stop(last.child, 'SIGKILL')).toBe('SIGKILL');
    const replacement = worker('terminal-recovery');
    await replacement.at('running');
    await eventually(
      () => jobState(message.eventId),
      (state) => state === 'failed',
      'the last crash to settle',
    );
    await eventually(
      () => video(id),
      (value) => value.state === 'error',
      'SQL reconciliation after BullMQ failed the stalled job',
    );
    expect(await video(id)).toMatchObject({
      state: 'error',
      error_code: 'PROCESSING_FAILED',
      error_message: expect.stringContaining('esgotou') as string,
    });
    expect(await attempts(id)).toMatchObject([
      { status: 'retry' },
      { status: 'retry' },
      { status: 'abandoned' },
    ]);
    console.info('recovered-last-crash', {
      video: id,
      attempts: 3,
      state: 'error',
    });
  }, 35_000);
});
