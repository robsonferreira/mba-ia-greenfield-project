import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { assertDisposableDatabase } from '../../src/test/guarded-test-migrations';
import { VideoStorage } from '../../src/videos/video-storage';
import { OutboxPublisher } from '../../src/videos/outbox-publisher';

async function run(): Promise<void> {
  if (
    process.env.DB_NAME !== 'streamtube_setup_test' ||
    !process.env.VIDEO_S3_BUCKET?.startsWith('start-upload-test-')
  ) {
    throw new Error('Disposable database and bucket are required');
  }
  const app = await NestFactory.create(AppModule, { logger: false });
  app.get(OutboxPublisher).onApplicationBootstrap = () => undefined;
  const runner = app.get(DataSource).createQueryRunner();
  try {
    await assertDisposableDatabase(runner);
  } finally {
    await runner.release();
  }
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );

  if (process.env.TEST_PAUSE_AFTER_ASSEMBLY === 'true') {
    app.get(VideoStorage).client.middlewareStack.add(
      (next, context) => async (args) => {
        const result = await next(args);
        if (context.commandName === 'CompleteMultipartUploadCommand') {
          process.send?.({ type: 'assembled' });
          // Parent kills this process before the storage call returns to the service.
          await new Promise<never>(() => undefined);
        }
        return result;
      },
      { step: 'initialize', name: 'pauseAfterAssembly' },
    );
  }
  await app.listen(0, '127.0.0.1');
  process.send?.({ type: 'ready', url: await app.getUrl() });
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
