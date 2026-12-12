import { MigrationExecutor, type DataSource, type QueryRunner } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { CreateUsersAndChannels1775687773260 } from './migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from './migrations/1777579850478-CreateAuthTokens';
import { createTestDataSource } from '../test/create-test-data-source';
import {
  applyTestMigrations,
  assertDisposableDatabase,
  revertTestMigration,
} from '../test/guarded-test-migrations';
import {
  createControlChannel,
  createVideoTestDataSource,
  VIDEO_MIGRATION,
  VIDEO_TABLES,
} from '../test/video-test-database';

const MANAGED_TABLES = [
  'users',
  'channels',
  'refresh_tokens',
  'verification_tokens',
];

describe('Database migrations (integration)', () => {
  let dataSource: DataSource;
  let runner: QueryRunner;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken],
      {
        synchronize: false,
        migrations: [
          CreateUsersAndChannels1775687773260,
          CreateAuthTokens1777579850478,
        ],
      },
    );

    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await assertDisposableDatabase(runner);
    await runner.startTransaction();

    for (const table of [...MANAGED_TABLES, 'migrations']) {
      await runner.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    }
    await runner.query(
      'DROP TYPE IF EXISTS "public"."verification_tokens_type_enum"',
    );
  });

  afterAll(async () => {
    if (!dataSource?.isInitialized) return;
    try {
      // Leave the shared database, including migrations from newer phases, as found.
      if (runner?.isTransactionActive) await runner.rollbackTransaction();
      try {
        if (runner) await applyTestMigrations(runner);
      } finally {
        await runner?.release();
      }
    } finally {
      await dataSource.destroy();
    }
  });

  it('should apply all migrations and create all four tables', async () => {
    const ranMigrations = await applyTestMigrations(runner);

    expect(ranMigrations).toHaveLength(2);

    const result = (await runner.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    )) as { table_name: string }[];
    const tableNames = result.map((r) => r.table_name);
    expect(tableNames).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
    ]);
  });

  it('should revert the last migration and remove token tables', async () => {
    await revertTestMigration(runner, 'CreateAuthTokens1777579850478');

    const result = (await runner.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      [['refresh_tokens', 'verification_tokens']],
    )) as { table_name: string }[];
    expect(result).toHaveLength(0);
  });
});

async function videoSchema(runner: QueryRunner) {
  const tables = (await runner.query(
    `SELECT tablename AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY name`,
    [VIDEO_TABLES],
  )) as { name: string }[];
  const indexes = (await runner.query(
    `SELECT indexname AS name, indexdef AS definition FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY name`,
    [VIDEO_TABLES],
  )) as { name: string; definition: string }[];
  const constraints = (await runner.query(
    `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace ns ON ns.oid = t.relnamespace
     WHERE ns.nspname = 'public' AND t.relname = ANY($1::text[]) ORDER BY name`,
    [VIDEO_TABLES],
  )) as { name: string; definition: string }[];
  return { tables, indexes, constraints };
}

describe('Video migration (integration)', () => {
  it('applies, reverts and reapplies only the video schema over the earlier phases', async () => {
    const source = await createVideoTestDataSource().initialize();
    const runner = source.createQueryRunner();
    try {
      await assertDisposableDatabase(runner);
      await runner.startTransaction();
      const executor = new MigrationExecutor(source, runner);
      const executed = await executor.getExecutedMigrations();
      if (executed[0]?.name === VIDEO_MIGRATION) {
        await revertTestMigration(runner, VIDEO_MIGRATION);
      }
      const baseline = (await executor.getExecutedMigrations()).map(
        ({ name }) => name,
      );
      expect(baseline).toEqual([
        'CreateAuthTokens1777579850478',
        'CreateUsersAndChannels1775687773260',
      ]);

      const channel = await createControlChannel(runner.manager);
      const control = async (): Promise<Channel> =>
        await runner.manager.getRepository(Channel).findOneOrFail({
          where: { id: channel.id },
          relations: { user: true },
        });
      const expected = await control();
      expect(expected.user.id).toBe(channel.user_id);

      expect(await applyTestMigrations(runner)).toEqual([VIDEO_MIGRATION]);
      const applied = await videoSchema(runner);
      expect(applied.tables.map(({ name }) => name)).toEqual(VIDEO_TABLES);
      expect(applied.indexes.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'idx_videos_channel',
          'idx_video_outbox_pending',
        ]),
      );
      expect(applied.constraints.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'uq_videos_code',
          'uq_video_outbox_version_type',
          'fk_videos_current_attempt',
        ]),
      );
      expect(await control()).toEqual(expected);

      await revertTestMigration(runner, VIDEO_MIGRATION);
      expect(await videoSchema(runner)).toEqual({
        tables: [],
        indexes: [],
        constraints: [],
      });
      expect(
        (await executor.getExecutedMigrations()).map(({ name }) => name),
      ).toEqual(baseline);
      expect(await control()).toEqual(expected);

      expect(await applyTestMigrations(runner)).toEqual([VIDEO_MIGRATION]);
      expect(await videoSchema(runner)).toEqual(applied);
      expect(await control()).toEqual(expected);
      // Remove only the fixture data before committing the migrated test schema.
      await runner.manager.getRepository(Channel).delete(channel.id);
      await runner.manager.getRepository(User).delete(channel.user_id);
      await runner.commitTransaction();
    } finally {
      try {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      } finally {
        await source.destroy();
      }
    }
  });
});
