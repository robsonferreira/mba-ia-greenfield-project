import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import videoConfig from '../config/video.config';
import { VideoOutboxModule } from '../videos/video-outbox.module';
import { assertDisposableDatabase } from './guarded-test-migrations';
import { createVideoTestDataSource } from './video-test-database';

export const OUTBOX_TEST_REDIS = 'streamtube-si036-redis';

export async function createOutboxTestContext(queueName: string) {
  const config = videoConfig();
  const module = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot(createVideoTestDataSource().options),
      VideoOutboxModule,
    ],
  })
    .overrideProvider(videoConfig.KEY)
    .useValue({
      ...config,
      redis: { host: OUTBOX_TEST_REDIS, port: 6379 },
      queueName,
    })
    .setLogger(new Logger())
    .compile();
  const runner = module.get(DataSource).createQueryRunner();
  try {
    try {
      await assertDisposableDatabase(runner);
    } finally {
      await runner.release();
    }
    // Tests call publishBatch explicitly to control the outage and crash points.
    return module;
  } catch (error) {
    await module.close();
    throw error;
  }
}
