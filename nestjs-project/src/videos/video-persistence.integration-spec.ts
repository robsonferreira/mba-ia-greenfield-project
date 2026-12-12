import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import {
  applyTestMigrations,
  assertDisposableDatabase,
} from '../test/guarded-test-migrations';
import {
  createControlChannel,
  createVideoTestDataSource,
} from '../test/video-test-database';
import { Video } from './entities/video.entity';
import { VideoOutbox } from './entities/video-outbox.entity';

describe('Video persistence (PostgreSQL)', () => {
  let source: DataSource;
  let runner: QueryRunner;

  beforeAll(async () => {
    source = await createVideoTestDataSource().initialize();
    runner = source.createQueryRunner();
    await applyTestMigrations(runner);
  });

  beforeEach(async () => {
    await assertDisposableDatabase(runner);
    await runner.startTransaction();
  });

  afterEach(async () => {
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
  });

  afterAll(async () => {
    try {
      await runner?.release();
    } finally {
      if (source?.isInitialized) await source.destroy();
    }
  });

  it('creates two draft videos with the same title in one channel', async () => {
    const channel = await createControlChannel(runner.manager);
    const videos = runner.manager.getRepository(Video);
    await videos.insert([
      { channel_id: channel.id, title: 'Same title', code: 'SameTitle001' },
      { channel_id: channel.id, title: 'Same title', code: 'SameTitle002' },
    ]);
    const rows = await videos.findBy({ channel_id: channel.id });
    expect(rows).toHaveLength(2);
    expect(rows.map(({ state, version }) => [state, version])).toEqual([
      ['draft', 1],
      ['draft', 1],
    ]);
    expect(rows.every(({ id, code }) => id !== code)).toBe(true);
  });

  it('rejects a nonexistent channel', async () => {
    await expect(
      runner.manager.getRepository(Video).insert({
        channel_id: randomUUID(),
        title: 'Orphan',
        code: 'MissingCh001',
      }),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });
  });

  it('rejects a repeated public code across channels', async () => {
    const first = await createControlChannel(runner.manager);
    const second = await createControlChannel(runner.manager);
    const videos = runner.manager.getRepository(Video);
    const data = { title: 'Duplicate', code: 'SameCode0001' };
    await videos.insert({ ...data, channel_id: first.id });
    await expect(
      videos.insert({ ...data, channel_id: second.id }),
    ).rejects.toMatchObject({
      driverError: { code: '23505', constraint: 'uq_videos_code' },
    });
  });

  it('rejects a second event of the same type for a video version', async () => {
    const channel = await createControlChannel(runner.manager);
    const video = await runner.manager.getRepository(Video).save({
      channel_id: channel.id,
      title: 'Outbox',
      code: 'OutboxVideo1',
    });
    const outbox = runner.manager.getRepository(VideoOutbox);
    const event = {
      video_id: video.id,
      version: video.version,
      type: 'video.process.v1',
    };
    await outbox.insert({ ...event, id: randomUUID() });
    await expect(
      outbox.insert({ ...event, id: randomUUID() }),
    ).rejects.toMatchObject({
      driverError: {
        code: '23505',
        constraint: 'uq_video_outbox_version_type',
      },
    });
  });

  it('requires a complete result to mark the video ready', async () => {
    const channel = await createControlChannel(runner.manager);
    await expect(
      runner.manager.getRepository(Video).insert({
        channel_id: channel.id,
        title: 'Incomplete',
        code: 'Incomplete01',
        state: 'ready',
        original_key: 'original.mp4',
        original_bytes: '800',
      }),
    ).rejects.toMatchObject({
      driverError: { code: '23514', constraint: 'ck_videos_ready' },
    });
  });
});
