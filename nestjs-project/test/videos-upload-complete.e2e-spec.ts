import { ListPartsCommand } from '@aws-sdk/client-s3';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import request from 'supertest';
import type { App } from 'supertest/types';
import { stageUpload } from '../src/test/complete-upload-fixture';
import { createStartUploadFixture } from '../src/test/start-upload-fixture';
import { VideoUpload } from '../src/videos/entities/video-upload.entity';

const REDIS_HOST = 'streamtube-si035-redis';
const PART_SIZE = 16 * 1024 * 1024;
const TEST_LIMIT = PART_SIZE + 4096;

type ApiMessage = { type: 'ready'; url: string } | { type: 'assembled' };

function apiMessage(
  process: ChildProcess,
  type: ApiMessage['type'],
): Promise<ApiMessage> {
  return new Promise((resolve, reject) => {
    const deadline = globalThis.setTimeout(() => {
      cleanup();
      reject(new Error(`API child did not report ${type}`));
    }, 12_000);
    const listener = (message: ApiMessage) => {
      if (message.type !== type) return;
      cleanup();
      resolve(message);
    };
    const exit = (code: number | null, signal: string | null) => {
      cleanup();
      reject(new Error(`API child exited before ${type}: ${code ?? signal}`));
    };
    function cleanup() {
      clearTimeout(deadline);
      process.off('message', listener);
      process.off('exit', exit);
    }
    process.on('message', listener);
    process.once('exit', exit);
  });
}

async function killApi(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

async function redisCommand(
  command: 'PING' | 'SHUTDOWN NOSAVE',
): Promise<string> {
  return await new Promise((resolve, reject) => {
    const socket = createConnection({ host: REDIS_HOST, port: 6379 });
    let reply = '';
    socket.setTimeout(1500, () =>
      socket.destroy(new Error('Redis probe timed out')),
    );
    socket.once('connect', () => socket.write(`${command}\r\n`));
    socket.on('data', (data: Buffer) => {
      reply += data.toString('utf8');
      if (command === 'PING' && reply.endsWith('\r\n')) socket.end();
    });
    socket.once('close', () => resolve(reply));
    socket.once('error', reject);
  });
}

describe('videos-upload-complete', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;

  beforeAll(async () => {
    fixture = await createStartUploadFixture({
      maxBytes: TEST_LIMIT,
      pauseCompletionRecovery: true,
      redisHost: REDIS_HOST,
    });
  });
  afterAll(async () => {
    await fixture?.close();
  });
  beforeEach(() => {
    fixture.app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  });

  function complete(
    staged: Awaited<ReturnType<typeof stageUpload>>,
    manifest = staged.parts,
    server: App = fixture.app.getHttpServer(),
  ) {
    const token = fixture.app
      .get(JwtService)
      .sign({ sub: staged.user.id, email: staged.user.email });
    const { code, uploadId } = staged.draft;
    return request(server)
      .post(`/videos/${code}/uploads/${uploadId}/complete`)
      .auth(token, { type: 'bearer' })
      .send({ parts: manifest });
  }

  it('aceitar-uma-vez-sob-concorrencia', async () => {
    const staged = await stageUpload(fixture, 1024, [1024]);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let assemblyCalls = 0;
    fixture.storage.client.middlewareStack.add(
      (next, context) => async (args) => {
        if (context.commandName === 'CompleteMultipartUploadCommand') {
          assemblyCalls++;
          enter();
          await barrier;
        }
        return await next(args);
      },
      { step: 'initialize', name: 'concurrentCompletion' },
    );
    const first = complete(staged)
      .expect(202)
      .then((response) => response);
    try {
      await Promise.race([
        entered,
        first.then(() => {
          throw new Error('Assembly barrier was not reached');
        }),
      ]);
      const concurrent = await complete(staged).expect(409);
      expect(concurrent.body).toMatchObject({ error: 'UPLOAD_FINALIZING' });
    } finally {
      release();
      try {
        await first;
      } finally {
        fixture.storage.client.middlewareStack.remove('concurrentCompletion');
      }
    }
    expect((await first).body).toEqual({
      code: staged.draft.code,
      state: 'processing',
      videoUrl: staged.draft.videoUrl,
    });
    await complete(staged).expect(200, (await first).body as object);
    await complete(staged, [{ number: 1, etag: '"changed"' }]).expect(409);
    expect(assemblyCalls).toBe(1);
    const after = await staged.snapshot();
    expect(after).toMatchObject({
      objectBytes: 1024,
      originalBytes: '1024',
      originalKey: staged.upload.original_key,
    });
    expect(after.jobs).toHaveLength(1);
  });

  it('recusar-manifesto-ou-soma-invalida', async () => {
    const incomplete = await stageUpload(fixture, PART_SIZE + 1024, [
      PART_SIZE,
    ]);
    const wrongTag = await stageUpload(fixture, 1024, [1024]);
    const wrongSize = await stageUpload(fixture, 1024, [512]);
    const tooLarge = await stageUpload(fixture, TEST_LIMIT, [PART_SIZE, 4097]);
    for (const [staged, manifest, status, error] of [
      [incomplete, incomplete.parts, 409, 'UPLOAD_MISMATCH'],
      [wrongTag, [{ number: 1, etag: '"invalid"' }], 409, 'UPLOAD_MISMATCH'],
      [wrongSize, wrongSize.parts, 409, 'UPLOAD_MISMATCH'],
      [tooLarge, tooLarge.parts, 413, 'VIDEO_TOO_LARGE'],
      [
        wrongTag,
        [...wrongTag.parts, ...wrongTag.parts],
        409,
        'UPLOAD_MISMATCH',
      ],
    ] as const) {
      const invalid = await complete(staged, [...manifest]).expect(status);
      expect(invalid.body).toMatchObject({ error });
      expect(await staged.snapshot()).toMatchObject({
        state: 'draft',
        phase: 'open',
        manifest: null,
        objectBytes: null,
        jobs: [],
      });
      const result = await fixture.storage.client.send(
        new ListPartsCommand({
          Bucket: fixture.storage.bucket,
          Key: staged.upload.original_key,
          UploadId: staged.upload.multipart_id ?? undefined,
        }),
      );
      expect(result.Parts).toHaveLength(staged.parts.length);
    }
    await complete(wrongTag).expect(202);
    expect((await wrongTag.snapshot()).jobs).toHaveLength(1);
  });

  it('reconciliar-objeto-montado-apos-queda', async () => {
    const staged = await stageUpload(fixture, 1024, [1024]);
    function launch(pause: boolean): ChildProcess {
      return fork(
        resolve(__dirname, 'fixtures/completion-api-process.ts'),
        [],
        {
          execArgv: ['-r', 'ts-node/register/transpile-only'],
          env: {
            ...process.env,
            DB_NAME: 'streamtube_setup_test',
            VIDEO_S3_BUCKET: fixture.storage.bucket,
            VIDEO_REDIS_HOST: REDIS_HOST,
            TEST_PAUSE_AFTER_ASSEMBLY: String(pause),
          },
        },
      );
    }
    let child = launch(true);
    try {
      const ready = await apiMessage(child, 'ready');
      if (ready.type !== 'ready') throw new Error('Wrong API child event');
      const assembled = apiMessage(child, 'assembled');
      const interrupted = complete(staged, staged.parts, ready.url).then(
        () => null,
        (error: unknown) => error,
      );
      await assembled;
      await killApi(child);
      expect(await interrupted).toMatchObject({ code: 'ECONNRESET' });

      const before = await staged.snapshot();
      expect(before).toMatchObject({
        objectBytes: 1024,
        state: 'draft',
        phase: 'finalizing',
        manifest: staged.parts,
        jobs: [],
      });
      expect(before.originalKey).toBeNull();
      await fixture.db
        .getRepository(VideoUpload)
        .update(staged.upload.id, { expires_at: new Date(0) });

      child = launch(false);
      const restarted = await apiMessage(child, 'ready');
      if (restarted.type !== 'ready') throw new Error('Wrong API child event');
      let after = await staged.snapshot();
      const deadline = Date.now() + 9000;
      while (after.state !== 'processing' && Date.now() < deadline) {
        await setTimeout(100);
        after = await staged.snapshot();
      }
      expect(after).toMatchObject({
        objectBytes: 1024,
        state: 'processing',
        phase: 'accepted',
        originalKey: staged.upload.original_key,
      });
      expect(after.jobs).toHaveLength(1);
      await complete(staged, staged.parts, restarted.url).expect(200);
      expect((await staged.snapshot()).jobs.map(({ id }) => id)).toEqual(
        after.jobs.map(({ id }) => id),
      );
    } finally {
      await killApi(child);
    }
  }, 30_000);

  it('aceitar-com-redis-indisponivel', async () => {
    const staged = await stageUpload(fixture, 1024, [1024]);
    // Only this dedicated, disposable test instance receives SHUTDOWN.
    expect(await redisCommand('PING')).toBe('+PONG\r\n');
    await redisCommand('SHUTDOWN NOSAVE');
    await expect(redisCommand('PING')).rejects.toThrow();
    await complete(staged).expect(202);
    const first = await staged.snapshot();
    expect(first).toMatchObject({ objectBytes: 1024, state: 'processing' });
    expect(first.jobs).toHaveLength(1);
    expect(first.jobs[0].sent_at).toBeNull();
    await complete(staged).expect(200);
    expect((await staged.snapshot()).jobs).toEqual(first.jobs);
  });
});
