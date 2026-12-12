import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, In, type EntityManager } from 'typeorm';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VideoProcessingAttempt } from './entities/video-processing-attempt.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { Video } from './entities/video.entity';
import type { ProcessedMedia } from './media-processing.service';
import {
  attemptDirectoryPrefix,
  attemptObjectPrefix,
  ownsProcessing,
  PROCESSING_OPTIONS,
  RECOVERY_EXHAUSTED,
  type ProcessingFailure,
  type ProcessingPolicy,
} from './processing-state';
import {
  VIDEO_PROCESS_EVENT,
  type VideoProcessingMessage,
} from './video-processing-message';

export interface ClaimedProcessing {
  attempt: VideoProcessingAttempt;
  originalKey: string;
  originalBytes: number;
}

type Claim =
  | { kind: 'claimed'; work: ClaimedProcessing }
  | { kind: 'wait'; delayMs: number }
  | { kind: 'terminal' }
  | { kind: 'exhausted' };

@Injectable()
export class ProcessingRepository {
  constructor(
    private readonly db: DataSource,
    @Inject(PROCESSING_OPTIONS) private readonly policy: ProcessingPolicy,
  ) {}

  async claim(message: VideoProcessingMessage): Promise<Claim> {
    return await this.db.transaction(async (tx) => {
      const video = await this.lockVideo(tx, message.videoId);
      if (!this.matches(video, message)) return { kind: 'terminal' };
      const event = await tx.getRepository(VideoOutbox).existsBy({
        id: message.eventId,
        video_id: video.id,
        version: video.version,
        type: message.type,
      });
      if (!event) return { kind: 'terminal' };

      const attempts = tx.getRepository(VideoProcessingAttempt);
      const current = await this.currentAttempt(tx, video);
      const now = await this.now(tx);
      if (
        current &&
        (current.status === 'active' || current.status === 'retry') &&
        current.lease_expires_at > now
      ) {
        return {
          kind: 'wait',
          delayMs: current.lease_expires_at.getTime() - now.getTime(),
        };
      }
      if (current?.status === 'active') {
        await attempts.update(current.id, { status: 'abandoned' });
      }
      const number = (current?.attempt_number ?? 0) + 1;
      if (number > this.policy.attempts) {
        await this.writeError(tx, video, RECOVERY_EXHAUSTED);
        return { kind: 'exhausted' };
      }
      const id = randomUUID();
      const attempt = await attempts.save({
        id,
        video_id: video.id,
        version: video.version,
        attempt_number: number,
        lease_expires_at: new Date(now.getTime() + this.policy.leaseMs),
        status: 'active',
        work_directory: attemptDirectoryPrefix(id),
      });
      await tx
        .getRepository(Video)
        .update(video.id, { current_attempt_id: id });
      return {
        kind: 'claimed',
        work: {
          attempt,
          originalKey: video.original_key,
          originalBytes: Number(video.original_bytes),
        },
      };
    });
  }

  async renew(attempt: VideoProcessingAttempt): Promise<boolean> {
    return await this.withOwner(attempt, async (tx, _video, now) => {
      await tx.getRepository(VideoProcessingAttempt).update(attempt.id, {
        lease_expires_at: new Date(now.getTime() + this.policy.leaseMs),
      });
    });
  }

  async complete(
    attempt: VideoProcessingAttempt,
    result: ProcessedMedia,
  ): Promise<boolean> {
    return await this.withOwner(attempt, async (tx, video) => {
      const prefix = attemptObjectPrefix(video.original_key, attempt.id);
      if (
        !result.coverKey.startsWith(prefix) ||
        (result.playbackKey !== video.original_key &&
          !result.playbackKey.startsWith(prefix))
      )
        throw new Error('Derivatives do not belong to the processing attempt');

      await tx.getRepository(Video).save({
        id: video.id,
        state: 'ready',
        cover_key: result.coverKey,
        playback_key: result.playbackKey,
        duration_ms: String(result.metadata.durationMs),
        metadata: {
          ...result.metadata,
          ...(result.partialPlayback && {
            partialPlayback: { ...result.partialPlayback },
          }),
        },
      });
      await tx.getRepository(VideoProcessingAttempt).update(attempt.id, {
        status: 'ready',
        cover_key: result.coverKey,
        playback_key: result.playbackKey,
      });
    });
  }

  async fail(
    attempt: VideoProcessingAttempt,
    failure: ProcessingFailure,
    delayMs: number,
  ): Promise<boolean> {
    return await this.withOwner(attempt, async (tx, video, now) => {
      await tx.getRepository(VideoProcessingAttempt).update(attempt.id, {
        status: failure.retryable ? 'retry' : 'failed',
        lease_expires_at: new Date(now.getTime() + delayMs),
      });
      if (!failure.retryable) await this.writeError(tx, video, failure);
    });
  }

  async pendingRecovery(cursor: string): Promise<VideoOutbox[]> {
    return await this.db
      .getRepository(VideoOutbox)
      .createQueryBuilder('event')
      .innerJoin(
        Video,
        'video',
        'video.id = event.video_id AND video.version = event.version',
      )
      .leftJoin(
        VideoProcessingAttempt,
        'attempt',
        'attempt.id = video.current_attempt_id',
      )
      .where('event.id > :cursor AND event.type = :type', {
        cursor,
        type: VIDEO_PROCESS_EVENT,
      })
      .andWhere('event.sent_at IS NOT NULL AND video.state = :state', {
        state: 'processing',
      })
      .andWhere(
        '(attempt.id IS NULL OR attempt.lease_expires_at <= clock_timestamp())',
      )
      .orderBy('event.id', 'ASC')
      .limit(20)
      .getMany();
  }

  async reconcile(event: VideoOutbox): Promise<boolean> {
    return await this.db.transaction(async (tx) => {
      const video = await this.lockVideo(tx, event.video_id);
      if (!this.matches(video, { version: event.version })) return false;
      const attempt = await this.currentAttempt(tx, video);
      if (attempt && attempt.lease_expires_at > (await this.now(tx)))
        return false;
      if (attempt?.status === 'active') {
        await tx
          .getRepository(VideoProcessingAttempt)
          .update(attempt.id, { status: 'abandoned' });
      }
      if (attempt && attempt.attempt_number >= this.policy.attempts) {
        await this.writeError(tx, video, RECOVERY_EXHAUSTED);
        return false;
      }
      return true;
    });
  }

  async retiredAttempts(cursor: string): Promise<VideoProcessingAttempt[]> {
    return await this.db
      .getRepository(VideoProcessingAttempt)
      .createQueryBuilder('attempt')
      .where('attempt.id > :cursor', { cursor })
      .andWhere('attempt.status IN (:...statuses)', {
        statuses: ['abandoned', 'retry', 'failed'],
      })
      .orderBy('attempt.id', 'ASC')
      .limit(20)
      .getMany();
  }

  async cleanupPrefix(attempt: VideoProcessingAttempt): Promise<string | null> {
    const video = await this.db
      .getRepository(Video)
      .findOneByOrFail({ id: attempt.video_id });
    const upload = await this.db.getRepository(VideoUpload).findOneBy({
      video_id: attempt.video_id,
      version: attempt.version,
    });
    const key =
      upload?.original_key ??
      (video.version === attempt.version ? video.original_key : null);
    return key ? attemptObjectPrefix(key, attempt.id) : null;
  }

  async unreferenced(keys: string[]): Promise<string[]> {
    if (!keys.length) return [];
    const targets = In(keys);
    const [videos, uploads] = await Promise.all([
      this.db.getRepository(Video).find({
        select: ['original_key', 'playback_key', 'cover_key'],
        where: [
          { original_key: targets },
          { playback_key: targets },
          { cover_key: targets },
        ],
      }),
      this.db
        .getRepository(VideoUpload)
        .find({ select: ['original_key'], where: { original_key: targets } }),
    ]);
    const used = new Set([
      ...videos.flatMap((video) => [
        video.original_key,
        video.playback_key,
        video.cover_key,
      ]),
      ...uploads.map((upload) => upload.original_key),
    ]);
    return keys.filter((key) => !used.has(key));
  }

  private async withOwner(
    attempt: VideoProcessingAttempt,
    action: (
      tx: EntityManager,
      video: Video & { original_key: string },
      now: Date,
    ) => Promise<void>,
  ): Promise<boolean> {
    return await this.db.transaction(async (tx) => {
      const video = await this.lockVideo(tx, attempt.video_id);
      if (!this.matches(video, attempt)) return false;
      const current = await this.currentAttempt(tx, video);
      const now = await this.now(tx);
      if (
        !current ||
        current.id !== attempt.id ||
        !ownsProcessing(video, current, now)
      )
        return false;
      await action(tx, video, now);
      return true;
    });
  }

  private async lockVideo(
    tx: EntityManager,
    id: string,
  ): Promise<Video | null> {
    return await tx.getRepository(Video).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  private matches(
    video: Video | null,
    message: { version: number },
  ): video is Video & { original_key: string; original_bytes: string } {
    return (
      !!video &&
      video.state === 'processing' &&
      video.version === message.version &&
      video.original_key !== null &&
      video.original_bytes !== null
    );
  }

  private async currentAttempt(
    tx: EntityManager,
    video: Video,
  ): Promise<VideoProcessingAttempt | null> {
    if (!video.current_attempt_id) return null;
    return await tx
      .getRepository(VideoProcessingAttempt)
      .findOneByOrFail({ id: video.current_attempt_id });
  }

  private async now(tx: EntityManager): Promise<Date> {
    const rows = await tx.query<{ now: Date }[]>(
      'SELECT clock_timestamp() AS now',
    );
    return rows[0].now;
  }

  private async writeError(
    tx: EntityManager,
    video: Video,
    failure: ProcessingFailure,
  ): Promise<void> {
    await tx.getRepository(Video).update(video.id, {
      state: 'error',
      error_code: failure.code,
      error_message: failure.message,
    });
  }
}
