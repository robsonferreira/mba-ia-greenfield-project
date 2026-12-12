import { getQueueToken } from '@nestjs/bullmq';
import { type Queue, Worker } from 'bullmq';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { DataSource, In, IsNull } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  createOutboxTestContext,
  OUTBOX_TEST_REDIS,
} from '../test/outbox-test-context';
import { createControlChannel } from '../test/video-test-database';
import { User } from '../users/entities/user.entity';
import { VideoOutbox } from './entities/video-outbox.entity';
import { Video } from './entities/video.entity';
import { OutboxPublisher } from './outbox-publisher';
import { OutboxRepository } from './outbox.repository';
import {
  VIDEO_PROCESS_EVENT,
  VIDEO_QUEUE_TOKEN,
  type VideoProcessingMessage,
} from './video-processing-message';

function redisCommand(command: 'PING' | 'SHUTDOWN'): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: OUTBOX_TEST_REDIS, port: 6379 });
    let reply = '';
    socket.setTimeout(1000, () =>
      socket.destroy(new Error('Redis probe timed out')),
    );
    socket.once('connect', () => socket.write(`${command}\r\n`));
    socket.on('data', (chunk: Buffer) => {
      reply += chunk.toString('utf8');
      if (reply.endsWith('\r\n')) socket.end();
    });
    socket.once('error', reject);
    socket.once('close', () => resolve(reply));
  });
}

async function waitForRedis(): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      if ((await redisCommand('PING')) === '+PONG\r\n') return;
    } catch {
      // The fixture supervisor restarts Redis on the same volume.
    }
    await setTimeout(100);
  }
  throw new Error('Disposable Redis did not become ready');
}

describe('Video outbox (PostgreSQL, BullMQ and Redis)', () => {
  const name = `outbox-test-${randomUUID()}`;
  let module: Awaited<ReturnType<typeof createOutboxTestContext>>;
  let db: DataSource;
  let queue: Queue<VideoProcessingMessage>;
  let publisher: OutboxPublisher;
  let channel: Channel;
  const videoIds: string[] = [];

  beforeAll(async () => {
    module = await createOutboxTestContext(name);
    db = module.get(DataSource);
    queue = module.get<Queue<VideoProcessingMessage>>(
      getQueueToken(VIDEO_QUEUE_TOKEN),
    );
    publisher = module.get(OutboxPublisher);
    if (await db.getRepository(VideoOutbox).countBy({ sent_at: IsNull() })) {
      throw new Error(
        'Run outbox integration tests on a disposable DB with no unrelated pending events',
      );
    }
    await waitForRedis();
    await queue.waitUntilReady();
    channel = await createControlChannel(db.manager);
  }, 15_000);

  afterAll(async () => {
    if (!module) return;
    try {
      await waitForRedis();
      await queue.obliterate({ force: true });
    } finally {
      try {
        if (channel) {
          await db.transaction(async (tx) => {
            if (videoIds.length) {
              await tx
                .getRepository(VideoOutbox)
                .delete({ video_id: In(videoIds) });
              await tx.getRepository(Video).delete(videoIds);
            }
            await tx.getRepository(Channel).delete(channel.id);
            await tx.getRepository(User).delete(channel.user_id);
          });
        }
      } finally {
        await module.close();
      }
    }
  }, 15_000);

  async function stage(): Promise<VideoOutbox> {
    const code = randomUUID();
    return await db.transaction(async (tx) => {
      const video = await tx.getRepository(Video).save({
        channel_id: channel.id,
        code,
        title: 'Outbox fixture',
        state: 'processing',
        original_key: `outbox-test/${code}`,
        original_bytes: '1024',
      });
      videoIds.push(video.id);
      return await tx.getRepository(VideoOutbox).save({
        video_id: video.id,
        version: video.version,
        type: VIDEO_PROCESS_EVENT,
      });
    });
  }

  it('keeps the event pending during outage and persists the job across a Redis restart', async () => {
    await queue.pause();
    const event = await stage();
    const events = db.getRepository(VideoOutbox);
    await redisCommand('SHUTDOWN');
    await expect(redisCommand('PING')).rejects.toThrow();
    await publisher.publishBatch();
    const pending = await events.findOneByOrFail({ id: event.id });
    expect(pending).toMatchObject({ sent_at: null, reservation_owner: null });
    expect(pending.next_delivery_at.getTime()).toBeGreaterThan(Date.now());
    expect(await publisher.publishBatch()).toBe(0);

    await waitForRedis();
    const deadline = Date.now() + 7000;
    let sent = await events.findOneByOrFail({ id: event.id });
    while (!sent.sent_at && Date.now() < deadline) {
      await publisher.publishBatch();
      sent = await events.findOneByOrFail({ id: event.id });
      if (!sent.sent_at) await setTimeout(100);
    }
    expect(sent.sent_at).not.toBeNull();
    const message = {
      eventId: event.id,
      videoId: event.video_id,
      version: event.version,
      type: VIDEO_PROCESS_EVENT,
    };
    expect(await queue.getJob(event.id)).toMatchObject({
      id: event.id,
      data: message,
    });
    await redisCommand('SHUTDOWN');
    await expect(redisCommand('PING')).rejects.toThrow();
    await waitForRedis();

    // A fresh consumer with the queue still paused sees the persisted job before taking work.
    const worker = new Worker<VideoProcessingMessage>(
      name,
      async (job) => {
        expect(job.id).toBe(event.id);
        expect(job.data).toEqual(message);
        await Promise.resolve();
        return 'received';
      },
      { connection: { host: OUTBOX_TEST_REDIS, port: 6379 }, autorun: false },
    );
    try {
      await worker.waitUntilReady();
      expect(await queue.getJob(event.id)).toMatchObject({
        id: event.id,
        data: message,
      });
      const completed = once(worker, 'completed');
      const running = worker.run();
      try {
        await queue.resume();
        await completed;
      } finally {
        await worker.close();
        await running;
      }
    } finally {
      await worker.close();
    }
    expect(
      (await db.getRepository(Video).findOneByOrFail({ id: event.video_id }))
        .state,
    ).toBe('processing');
  }, 30_000);

  it('takes over after killing a publisher that already received the BullMQ acknowledgement', async () => {
    const event = await stage();
    const child = fork(
      resolve(__dirname, '../../test/fixtures/outbox-publisher-process.ts'),
      [],
      {
        execArgv: ['-r', 'ts-node/register/transpile-only'],
        env: { ...process.env, TEST_OUTBOX_QUEUE: name },
      },
    );
    try {
      const signal = AbortSignal.timeout(12_000);
      const [{ id, attempt }] = (await once(child, 'message', { signal })) as [
        { id: string; attempt: string },
      ];
      expect(id).toBe(event.id);
      expect(await queue.getJob(event.id)).toMatchObject({ id: event.id });
      expect(
        await db.getRepository(VideoOutbox).findOneByOrFail({ id }),
      ).toMatchObject({
        sent_at: null,
        reservation_owner: attempt,
      });
      expect(await publisher.publishBatch()).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    }
    // Advance the stored lease deadline instead of waiting a production 30 seconds.
    await db
      .getRepository(VideoOutbox)
      .update(event.id, { reserved_until: new Date(0) });
    const add = jest.spyOn(queue, 'add');
    try {
      expect(await publisher.publishBatch()).toBe(1);
      expect(add).toHaveBeenCalledWith(
        VIDEO_PROCESS_EVENT,
        expect.objectContaining({ eventId: event.id }),
        expect.objectContaining({ jobId: event.id }),
      );
    } finally {
      add.mockRestore();
    }
    const sent = await db
      .getRepository(VideoOutbox)
      .findOneByOrFail({ id: event.id });
    expect(sent.sent_at).toBeInstanceOf(Date);
    expect(sent.reservation_owner).toBeNull();
    const queued = await queue.getJobs(['waiting', 'completed']);
    expect(queued.filter(({ id }) => id === event.id)).toHaveLength(1);
  }, 20_000);

  it('splits available rows across concurrent publishers without duplicate reservations', async () => {
    const another = new OutboxPublisher(module.get(OutboxRepository), queue);
    const staged = await Promise.all(Array.from({ length: 21 }, () => stage()));
    const add = jest.spyOn(queue, 'add');
    try {
      const counts = await Promise.all([
        publisher.publishBatch(),
        another.publishBatch(),
      ]);
      expect(counts.sort((a, b) => a - b)).toEqual([1, 20]);
      expect(add).toHaveBeenCalledTimes(21);
      expect(
        new Set(add.mock.calls.map(([, , options]) => options?.jobId)),
      ).toEqual(new Set(staged.map(({ id }) => id)));
      const rows = await db
        .getRepository(VideoOutbox)
        .findBy({ id: In(staged.map(({ id }) => id)) });
      expect(
        rows.every(
          ({ sent_at, reservation_owner }) =>
            sent_at && reservation_owner === null,
        ),
      ).toBe(true);
    } finally {
      add.mockRestore();
    }
  });
});
