import { createOutboxTestContext } from '../../src/test/outbox-test-context';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { OutboxPublisher } from '../../src/videos/outbox-publisher';
import { OutboxRepository } from '../../src/videos/outbox.repository';
import { VIDEO_QUEUE_TOKEN } from '../../src/videos/video-processing-message';

async function run(): Promise<void> {
  const name = process.env.TEST_OUTBOX_QUEUE;
  if (!name?.startsWith('outbox-test-'))
    throw new Error('Disposable queue required');
  const module = await createOutboxTestContext(name);
  try {
    // This is reached only after the real BullMQ queue acknowledged the job.
    module.get(OutboxRepository).markSent = async (id, attempt) => {
      process.send?.({ id, attempt });
      return await new Promise<never>(() => undefined);
    };
    await module.get<Queue>(getQueueToken(VIDEO_QUEUE_TOKEN)).waitUntilReady();
    await module.get(OutboxPublisher).publishBatch();
  } finally {
    await module.close();
  }
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
