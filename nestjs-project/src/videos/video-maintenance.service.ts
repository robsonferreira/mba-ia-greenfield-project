import {
  AbortMultipartUploadCommand,
  DeleteObjectsCommand,
  ListMultipartUploadsCommand,
  paginateListObjectsV2,
} from '@aws-sdk/client-s3';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import videoConfig from '../config/video.config';
import type { VideoProcessingAttempt } from './entities/video-processing-attempt.entity';
import { ProcessingRepository } from './processing.repository';
import {
  attemptDirectoryPrefix,
  PROCESSING_OPTIONS,
  PROCESSING_QUEUE,
  type ProcessingPolicy,
} from './processing-state';
import {
  VIDEO_PROCESS_EVENT,
  type VideoProcessingMessage,
} from './video-processing-message';
import { VideoStorage } from './video-storage';

const FIRST_ID = '00000000-0000-0000-0000-000000000000';
const DERIVATIVE = /^[a-f\d-]{36}\/(?:cover\.jpg|playback\.mp4)$/i;

@Injectable()
export class VideoMaintenanceService implements OnModuleDestroy {
  private readonly logger = new Logger(VideoMaintenanceService.name);
  private eventCursor = FIRST_ID;
  private attemptCursor = FIRST_ID;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    @Inject(PROCESSING_QUEUE)
    private readonly queue: Queue<VideoProcessingMessage>,
    @Inject(PROCESSING_OPTIONS) private readonly policy: ProcessingPolicy,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
    private readonly repository: ProcessingRepository,
    private readonly storage: VideoStorage,
  ) {}

  start(): void {
    this.timer ??= setInterval(() => {
      this.running ??= this.run().finally(() => {
        this.running = undefined;
      });
    }, this.policy.maintenanceMs);
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private async run(): Promise<void> {
    try {
      const events = await this.repository.pendingRecovery(this.eventCursor);
      this.eventCursor = events.at(-1)?.id ?? FIRST_ID;
      for (const event of events) {
        try {
          const job = await this.queue.getJob(event.id);
          const state = await job?.getState();
          if (job && state !== 'completed' && state !== 'failed') continue;
          if (!(await this.repository.reconcile(event))) continue;
          if (job) {
            await job.retry(state === 'completed' ? 'completed' : 'failed');
          } else {
            await this.queue.add(
              VIDEO_PROCESS_EVENT,
              {
                type: VIDEO_PROCESS_EVENT,
                eventId: event.id,
                videoId: event.video_id,
                version: event.version,
              },
              { jobId: event.id, removeOnComplete: false, removeOnFail: false },
            );
          }
        } catch {
          this.logger.warn({
            eventId: event.id,
            message: 'Video queue reconciliation will retry',
          });
        }
      }
    } catch {
      this.logger.warn('Could not scan videos for processing recovery');
    }

    try {
      const attempts = await this.repository.retiredAttempts(
        this.attemptCursor,
      );
      this.attemptCursor = attempts.at(-1)?.id ?? FIRST_ID;
      if (!attempts.length) return;
      const directories = await readdir(this.config.workDirectory, {
        withFileTypes: true,
      });
      for (const attempt of attempts) {
        try {
          await this.collectObjects(attempt);
          const prefix = attemptDirectoryPrefix(attempt.id);
          for (const directory of directories) {
            if (directory.isDirectory() && directory.name.startsWith(prefix)) {
              await rm(join(this.config.workDirectory, directory.name), {
                recursive: true,
                force: true,
              });
            }
          }
        } catch {
          this.logger.warn({
            attemptId: attempt.id,
            message: 'Orphan cleanup will retry',
          });
        }
      }
    } catch {
      this.logger.warn('Could not scan retired media attempts');
    }
  }

  private async collectObjects(attempt: VideoProcessingAttempt): Promise<void> {
    // Retired attempt states are irreversible. New attempts get different keys.
    const prefix = await this.repository.cleanupPrefix(attempt);
    if (!prefix) return;
    const { client, bucket } = this.storage;
    const target = { Bucket: bucket, Prefix: prefix };
    const pagination = { client, stopOnSameToken: true };
    const options = { abortSignal: AbortSignal.timeout(15_000) };
    const isDerivative = (key: string): boolean =>
      key.startsWith(prefix) && DERIVATIVE.test(key.slice(prefix.length));
    for await (const page of paginateListObjectsV2(
      pagination,
      target,
      options,
    )) {
      const keys = (page.Contents ?? []).flatMap(({ Key }) =>
        Key && isDerivative(Key) ? [Key] : [],
      );
      const unused = await this.repository.unreferenced(keys);
      if (!unused.length) continue;
      const response = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: unused.map((Key) => ({ Key })) },
        }),
        options,
      );
      if (response.Errors?.length)
        throw new Error('Could not remove all orphaned derivatives');
    }
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;
    for (;;) {
      const page = await client.send(
        new ListMultipartUploadsCommand({
          ...target,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
        options,
      );
      for (const { Key, UploadId } of page.Uploads ?? []) {
        if (Key && UploadId && isDerivative(Key)) {
          await client.send(
            new AbortMultipartUploadCommand({ Bucket: bucket, Key, UploadId }),
            options,
          );
        }
      }
      if (!page.IsTruncated) break;
      if (
        !page.NextKeyMarker ||
        (page.NextKeyMarker === keyMarker &&
          page.NextUploadIdMarker === uploadIdMarker)
      ) {
        throw new Error('Invalid multipart cleanup pagination');
      }
      keyMarker = page.NextKeyMarker;
      uploadIdMarker = page.NextUploadIdMarker;
    }
  }
}
