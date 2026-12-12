import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { MediaProcessingService } from './media-processing.service';
import { ProcessingRepository } from './processing.repository';
import {
  describeProcessingFailure,
  PROCESSING_OPTIONS,
  RECOVERY_EXHAUSTED,
  type ProcessingPolicy,
} from './processing-state';
import {
  VIDEO_PROCESS_EVENT,
  type VideoProcessingMessage,
} from './video-processing-message';
import { VideoStorage } from './video-storage';

@Injectable()
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly repository: ProcessingRepository,
    private readonly media: MediaProcessingService,
    private readonly storage: VideoStorage,
    @Inject(PROCESSING_OPTIONS) private readonly policy: ProcessingPolicy,
  ) {
    super();
  }

  async process(
    job: Job<VideoProcessingMessage>,
    token?: string,
  ): Promise<void> {
    const message = job.data;
    const uuid =
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    if (
      job.name !== VIDEO_PROCESS_EVENT ||
      message?.type !== VIDEO_PROCESS_EVENT ||
      !uuid.test(message.eventId) ||
      !uuid.test(message.videoId) ||
      !Number.isInteger(message.version) ||
      message.version < 1
    ) {
      throw new UnrecoverableError('Invalid video processing message');
    }

    const claim = await this.repository.claim(message);
    if (claim.kind === 'terminal') return;
    if (claim.kind === 'exhausted')
      throw new UnrecoverableError(RECOVERY_EXHAUSTED.message);
    if (claim.kind === 'wait') await this.defer(job, token, claim.delayMs);
    if (claim.kind !== 'claimed') return;

    const { attempt, originalKey, originalBytes } = claim.work;
    const ids = {
      ...message,
      attemptId: attempt.id,
      attempt: attempt.attempt_number,
    };
    const controller = new AbortController();
    let renewing: Promise<void> | undefined;

    const heartbeat = setInterval(() => {
      renewing ??= this.repository
        .renew(attempt)
        .then((renewed) => {
          if (!renewed) controller.abort();
        })
        .catch(() => {
          controller.abort();
          this.logger.warn({ ...ids, message: 'Lease renewal failed' });
        })
        .finally(() => {
          renewing = undefined;
        });
    }, this.policy.heartbeatMs);

    try {
      let committed: boolean;
      try {
        const result = await this.media.process({
          originalKey,
          originalBytes,
          attemptId: attempt.id,
          signal: controller.signal,
        });
        const [coverBytes, playbackBytes] = await Promise.all([
          this.storage.objectSize(result.coverKey),
          this.storage.objectSize(result.playbackKey),
        ]);
        controller.signal.throwIfAborted();
        if (!coverBytes || !playbackBytes)
          throw new Error('Media derivative is unavailable');
        committed = await this.repository.complete(attempt, result);
      } catch (error) {
        const failure = describeProcessingFailure(error);
        failure.retryable &&= attempt.attempt_number < this.policy.attempts;
        const delay = failure.retryable
          ? this.policy.retryMs * 2 ** (attempt.attempt_number - 1)
          : 0;
        const recorded = await this.repository.fail(attempt, failure, delay);
        if (!recorded) await this.defer(job, token, this.policy.retryMs);
        this.logger.warn({
          ...ids,
          code: failure.code,
          retry: failure.retryable,
        });
        if (failure.retryable) await this.defer(job, token, delay);
        throw new UnrecoverableError(failure.message);
      }
      if (!committed) await this.defer(job, token, this.policy.retryMs);
      this.logger.log({ ...ids, state: 'ready' });
    } finally {
      clearInterval(heartbeat);
      await renewing;
    }
  }

  @OnWorkerEvent('error')
  onWorkerError(error: Error): void {
    this.logger.warn({
      message: 'Video queue worker error',
      error: error.name,
    });
  }

  private async defer(
    job: Job<VideoProcessingMessage>,
    token: string | undefined,
    delayMs: number,
  ): Promise<never> {
    if (!token) throw new Error('Missing BullMQ lock token');
    await job.moveToDelayed(Date.now() + Math.max(50, delayMs), token);
    throw new DelayedError();
  }
}
