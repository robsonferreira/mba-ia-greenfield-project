import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { VideoOutbox } from './entities/video-outbox.entity';
import { OutboxRepository } from './outbox.repository';
import {
  VIDEO_PROCESS_EVENT,
  VIDEO_QUEUE_TOKEN,
  type VideoProcessingMessage,
} from './video-processing-message';

const POLL_INTERVAL_MS = 1_000;
const REDIS_TIMEOUT_MS = 3_000;

@Injectable()
export class OutboxPublisher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OutboxPublisher.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private client?: Awaited<Queue<VideoProcessingMessage>['client']>;
  private stopping = false;

  constructor(
    private readonly outbox: OutboxRepository,
    @InjectQueue(VIDEO_QUEUE_TOKEN)
    private readonly queue: Queue<VideoProcessingMessage>,
  ) {
    this.queue.on('error', () =>
      this.logger.warn('Video queue connection error'),
    );
    void this.observeConnection();
  }

  onApplicationBootstrap(): void {
    this.schedule(0);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.running;
  }

  async publishBatch(): Promise<number> {
    const attempt = randomUUID();
    const batch = await this.outbox.reserve(attempt);
    // Reserve commits before any network call. A timeout never deletes the row or changes the job ID.
    const outcomes = await Promise.allSettled(
      batch.map((event) => this.publish(event, attempt)),
    );
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.status === 'rejected') {
        this.logger.warn({
          message: 'Could not update the outbox; reservation can expire',
          ...this.identifiers(batch[index], attempt),
        });
      }
    }
    return batch.length;
  }

  private async publish(event: VideoOutbox, attempt: string): Promise<void> {
    const message: VideoProcessingMessage = {
      eventId: event.id,
      videoId: event.video_id,
      version: event.version,
      type: VIDEO_PROCESS_EVENT,
    };
    const ids = this.identifiers(event, attempt);
    try {
      await this.enqueue(message);
    } catch {
      this.logger.warn({
        message: 'Queue acknowledgement unavailable; retrying',
        ...ids,
      });
      await this.outbox.retryLater(event.id, attempt);
      return;
    }
    const marked = await this.outbox.markSent(event.id, attempt);
    if (marked)
      this.logger.log({ message: 'Outbox delivery acknowledged', ...ids });
  }

  private async enqueue(message: VideoProcessingMessage): Promise<void> {
    if (this.client?.status !== 'ready') throw new Error('Queue unavailable');
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error('Queue acknowledgement timed out'));
          }, REDIS_TIMEOUT_MS);
        }),
        this.queue.add(message.type, message, {
          jobId: message.eventId,
          removeOnComplete: false,
          removeOnFail: false,
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async observeConnection(): Promise<void> {
    try {
      this.client = await this.queue.waitUntilReady();
    } catch {
      this.logger.warn('Video queue initialization failed');
    }
  }

  private identifiers(event: VideoOutbox, attempt: string) {
    return {
      eventId: event.id,
      videoId: event.video_id,
      version: event.version,
      attempt,
    };
  }

  private schedule(delay: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.running = this.tick();
    }, delay);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    try {
      await this.publishBatch();
    } catch {
      this.logger.warn('Unable to reserve video outbox entries');
    } finally {
      this.schedule(POLL_INTERVAL_MS);
    }
  }
}
