import { MigrationExecutor, type QueryRunner } from 'typeorm';

export async function assertDisposableDatabase(
  runner: QueryRunner,
): Promise<void> {
  const rows = (await runner.query('SELECT current_database() AS name')) as {
    name: string;
  }[];
  if (rows[0]?.name !== 'streamtube_setup_test') {
    throw new Error(`Expected streamtube_setup_test, got ${rows[0]?.name}`);
  }
}

export async function applyTestMigrations(
  runner: QueryRunner,
): Promise<string[]> {
  await assertDisposableDatabase(runner);
  const executor = new MigrationExecutor(runner.connection, runner);
  executor.transaction = 'all';
  return (await executor.executePendingMigrations()).map(({ name }) => name);
}

export async function revertTestMigration(
  runner: QueryRunner,
  expected: string,
): Promise<void> {
  await assertDisposableDatabase(runner);
  const executor = new MigrationExecutor(runner.connection, runner);
  const [latest] = await executor.getExecutedMigrations();
  if (latest?.name !== expected) {
    throw new Error(
      `Expected latest migration ${expected}, got ${latest?.name}`,
    );
  }
  await executor.undoLastMigration();
}
