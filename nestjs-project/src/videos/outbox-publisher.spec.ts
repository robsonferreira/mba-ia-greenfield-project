import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { OutboxPublisher } from './outbox-publisher';
import { OutboxRepository } from './outbox.repository';
import {
  VIDEO_PROCESS_EVENT,
  VIDEO_QUEUE_TOKEN,
} from './video-processing-message';

async function setup() {
  const event = { id: randomUUID(), video_id: randomUUID(), version: 1 };
  const outbox = {
    reserve: jest
      .fn<Promise<(typeof event)[]>, [string]>()
      .mockResolvedValue([event]),
    markSent: jest.fn().mockResolvedValue(true),
    retryLater: jest.fn().mockResolvedValue(undefined),
  };
  const queue = {
    on: jest.fn(),
    waitUntilReady: jest.fn().mockResolvedValue({ status: 'ready' }),
    add: jest.fn(),
  };
  const module = await Test.createTestingModule({
    providers: [
      OutboxPublisher,
      { provide: OutboxRepository, useValue: outbox },
      { provide: getQueueToken(VIDEO_QUEUE_TOKEN), useValue: queue },
    ],
  }).compile();
  return {
    event,
    queue,
    outbox,
    publisher: module.get(OutboxPublisher),
    module,
  };
}

describe('OutboxPublisher', () => {
  it('marks sent only after the broker acknowledges the event identity', async () => {
    const { event, queue, outbox, publisher, module } = await setup();
    let arrived!: () => void;
    let acknowledge!: () => void;
    const entering = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const confirmation = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    queue.add.mockImplementation(() => {
      arrived();
      return confirmation;
    });

    try {
      const delivery = publisher.publishBatch();
      await entering;
      expect(outbox.markSent).not.toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalledWith(
        VIDEO_PROCESS_EVENT,
        {
          eventId: event.id,
          videoId: event.video_id,
          version: event.version,
          type: VIDEO_PROCESS_EVENT,
        },
        { jobId: event.id, removeOnComplete: false, removeOnFail: false },
      );
      acknowledge();
      await delivery;
      expect(outbox.markSent).toHaveBeenCalledWith(
        event.id,
        outbox.reserve.mock.calls[0][0],
      );
    } finally {
      acknowledge();
      await module.close();
    }
  });

  it('schedules retry without marking sent and publishes the same job ID on recovery', async () => {
    const { event, queue, outbox, publisher, module } = await setup();
    queue.add
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ id: event.id });
    try {
      await publisher.publishBatch();
      expect(outbox.markSent).not.toHaveBeenCalled();
      expect(outbox.retryLater).toHaveBeenCalledWith(
        event.id,
        outbox.reserve.mock.calls[0][0],
      );
      await publisher.publishBatch();
      expect(
        queue.add.mock.calls.map(
          ([, , options]) => (options as { jobId: string }).jobId,
        ),
      ).toEqual([event.id, event.id]);
      expect(outbox.markSent).toHaveBeenCalledWith(
        event.id,
        outbox.reserve.mock.calls[1][0],
      );
    } finally {
      await module.close();
    }
  });
});
