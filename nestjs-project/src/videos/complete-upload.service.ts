import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { DataSource, QueryFailedError } from 'typeorm';
import { DomainException } from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import type {
  CompletedUploadDto,
  CompletionPartDto,
} from './dto/complete-upload.dto';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { Video } from './entities/video.entity';
import { VideoStorage } from './video-storage';

const RECOVERY_INTERVAL_MS = 2_000;
const RECOVERY_PAGE_SIZE = 20;
import { VIDEO_PROCESS_EVENT } from './video-processing-message';

class CompleteUploadException extends DomainException {}

function finalizing(): CompleteUploadException {
  return new CompleteUploadException(
    'UPLOAD_FINALIZING',
    409,
    'Upload completion is in progress. Check the video status and retry.',
  );
}

function mismatch(): CompleteUploadException {
  return new CompleteUploadException(
    'UPLOAD_MISMATCH',
    409,
    'Manifest or stored bytes differ from the expected upload',
  );
}

function tooLarge(): CompleteUploadException {
  return new CompleteUploadException(
    'VIDEO_TOO_LARGE',
    413,
    'Uploaded bytes exceed the video upload limit',
  );
}

function driverCode(error: { driverError: unknown }): string | undefined {
  return (error.driverError as { code?: string }).code;
}

function sameManifest(
  saved: CompletionPartDto[] | null,
  parts: CompletionPartDto[],
): boolean {
  return (
    saved !== null &&
    saved.length === parts.length &&
    parts.every(
      ({ number, etag }, index) =>
        number === saved[index].number && etag === saved[index].etag,
    )
  );
}

@Injectable()
export class CompleteUploadService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(CompleteUploadService.name);
  private timer?: NodeJS.Timeout;
  private recovery?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly db: DataSource,
    private readonly storage: VideoStorage,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  onApplicationBootstrap(): void {
    this.scheduleRecovery(0);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.recovery;
  }

  async complete(
    userId: string,
    code: string,
    uploadId: string,
    parts: CompletionPartDto[],
  ): Promise<{ accepted: boolean; result: CompletedUploadDto }> {
    const replay = await this.reserve(userId, code, uploadId, parts);
    if (replay) return { accepted: false, result: replay };
    return await this.finish(uploadId, parts);
  }

  private async reserve(
    userId: string,
    code: string,
    uploadId: string,
    parts: CompletionPartDto[],
  ): Promise<CompletedUploadDto | null> {
    try {
      return await this.db.transaction(async (manager) => {
        const uploads = manager.getRepository(VideoUpload);
        const upload = isUUID(uploadId)
          ? await uploads
              .createQueryBuilder('upload')
              .innerJoinAndSelect('upload.video', 'video')
              .innerJoin('video.channel', 'channel')
              .where(
                'upload.id = :uploadId AND video.code = :code AND channel.user_id = :userId',
                { uploadId, code, userId },
              )
              .andWhere('upload.version = video.version')
              .setLock('pessimistic_write', undefined, ['upload'])
              .setOnLocked('nowait')
              .getOne()
          : null;
        if (!upload)
          throw new CompleteUploadException(
            'VIDEO_NOT_FOUND',
            404,
            'Video or upload session not found',
          );
        if (upload.phase === 'accepted') {
          if (!sameManifest(upload.completion_manifest, parts))
            throw mismatch();
          return this.result(upload.video);
        }
        if (upload.phase === 'rejected') throw mismatch();
        if (upload.phase !== 'open' || upload.video.state !== 'draft')
          throw finalizing();
        if (upload.expires_at.getTime() <= Date.now()) {
          throw new CompleteUploadException(
            'UPLOAD_EXPIRED',
            410,
            'Upload session has expired',
          );
        }
        if (!upload.multipart_id) {
          throw new CompleteUploadException(
            'STORAGE_UNAVAILABLE',
            503,
            'Repeat the original request to initialize this upload',
          );
        }

        await uploads.update(upload.id, {
          phase: 'finalizing',
          completion_manifest: parts.map(({ number, etag }) => ({
            number,
            etag,
          })),
        });
        return null;
      });
    } catch (error) {
      if (error instanceof QueryFailedError && driverCode(error) === '55P03')
        throw finalizing();
      throw error;
    }
  }

  private async finish(
    uploadId: string,
    requested?: CompletionPartDto[],
  ): Promise<{ accepted: boolean; result: CompletedUploadDto }> {
    try {
      const outcome = await this.db.transaction(async (manager) => {
        const uploads = manager.getRepository(VideoUpload);
        const upload = await uploads
          .createQueryBuilder('upload')
          .innerJoinAndSelect('upload.video', 'video')
          .where('upload.id = :uploadId AND upload.version = video.version', {
            uploadId,
          })
          .setLock('pessimistic_write', undefined, ['upload'])
          .setOnLocked('nowait')
          .getOne();
        if (
          requested &&
          upload &&
          !sameManifest(upload.completion_manifest, requested)
        )
          throw mismatch();
        if (upload?.phase === 'accepted')
          return { accepted: false, result: this.result(upload.video) };
        if (
          upload?.phase !== 'finalizing' ||
          !upload.multipart_id ||
          !upload.completion_manifest ||
          upload.video.state !== 'draft'
        ) {
          throw finalizing();
        }

        const assembled = await this.assemble(
          upload,
          upload.multipart_id,
          upload.completion_manifest,
        );
        if ('failure' in assembled) {
          await uploads.update(
            upload.id,
            assembled.open
              ? { phase: 'open', completion_manifest: null }
              : { phase: 'rejected' },
          );
          return assembled.failure;
        }
        const bytes = String(assembled.size);
        const changed = await manager.getRepository(Video).update(
          { id: upload.video_id, version: upload.version, state: 'draft' },
          {
            state: 'processing',
            original_key: upload.original_key,
            original_bytes: bytes,
          },
        );
        if (changed.affected !== 1) throw finalizing();
        await manager.getRepository(VideoOutbox).insert({
          video_id: upload.video_id,
          version: upload.version,
          type: VIDEO_PROCESS_EVENT,
        });
        await uploads.update(upload.id, { phase: 'accepted' });
        upload.video.state = 'processing';
        return { accepted: true, result: this.result(upload.video) };
      });
      if (outcome instanceof CompleteUploadException) throw outcome;
      return outcome;
    } catch (error) {
      if (error instanceof QueryFailedError && driverCode(error) === '55P03')
        throw finalizing();
      throw error;
    }
  }

  private async assemble(
    upload: VideoUpload,
    multipartId: string,
    manifest: CompletionPartDto[],
  ): Promise<
    { size: number } | { failure: CompleteUploadException; open: boolean }
  > {
    const key = upload.original_key;
    const expected = Number(upload.expected_bytes);
    try {
      let size = await this.storage.objectSize(key);
      if (size === null) {
        const received = await this.storage.listParts(key, multipartId);
        const failure = this.validateManifest(manifest, received, expected);
        if (failure) return { failure, open: true };

        try {
          await this.storage.completeMultipart(key, multipartId, manifest);
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !['InvalidPart', 'InvalidPartOrder', 'EntityTooSmall'].includes(
              error.name,
            )
          )
            throw error;
          // Only reopen after MinIO confirms the same multipart still exists.
          await this.storage.listParts(key, multipartId);
          return { failure: mismatch(), open: true };
        }
        size = await this.storage.objectSize(key);
        if (size === null) throw new Error('Completed object was not found');
      }
      if (size > this.config.maxBytes)
        return { failure: tooLarge(), open: false };
      if (size !== expected) return { failure: mismatch(), open: false };
      return { size };
    } catch (error: unknown) {
      throw Object.assign(
        new CompleteUploadException(
          'STORAGE_UNAVAILABLE',
          503,
          'Storage outcome could not be confirmed. The upload remains reserved.',
        ),
        { cause: error },
      );
    }
  }

  private validateManifest(
    manifest: CompletionPartDto[],
    received: { number: number; etag: string; sizeBytes: number }[],
    expected: number,
  ): CompleteUploadException | undefined {
    const inventory = new Map(received.map((part) => [part.number, part]));
    const selected = new Set(manifest.map(({ number }) => number));
    let bytes = 0;
    for (const number of selected)
      bytes += inventory.get(number)?.sizeBytes ?? 0;
    if (bytes > this.config.maxBytes) return tooLarge();

    const partSize = this.config.partBytes;
    if (
      bytes !== expected ||
      manifest.length !== Math.ceil(expected / partSize) ||
      manifest.some(({ number, etag }, index) => {
        const part = inventory.get(number);
        return (
          number !== index + 1 ||
          part?.etag !== etag ||
          part.sizeBytes !== Math.min(partSize, expected - index * partSize)
        );
      })
    )
      return mismatch();
  }

  private result(video: Video): CompletedUploadDto {
    return {
      code: video.code,
      state: video.state,
      videoUrl: `/videos/${video.code}`,
    };
  }

  private scheduleRecovery(delay: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.recovery = this.recoverPending();
    }, delay);
    this.timer.unref();
  }

  private async recoverPending(): Promise<void> {
    try {
      const cutoff = new Date(Date.now() - RECOVERY_INTERVAL_MS);
      let cursor: string | undefined;
      while (!this.stopping) {
        const query = this.db
          .getRepository(VideoUpload)
          .createQueryBuilder('upload')
          .select(['upload.id'])
          .where('upload.phase = :phase AND upload.updated_at <= :cutoff', {
            phase: 'finalizing',
            cutoff,
          })
          .orderBy('upload.id', 'ASC')
          .take(RECOVERY_PAGE_SIZE);
        if (cursor) query.andWhere('upload.id > :cursor', { cursor });
        const batch = await query.getMany();
        if (!batch.length) break;
        for (const { id } of batch) {
          if (this.stopping) break;
          try {
            await this.finish(id);
          } catch (error) {
            if (
              !(error instanceof CompleteUploadException) ||
              error.httpStatus === 503
            ) {
              this.logger.warn(`Could not reconcile upload ${id}`);
            }
          }
          cursor = id;
        }
      }
    } catch (error) {
      this.logger.warn('Could not query pending upload completions', error);
    } finally {
      this.scheduleRecovery(RECOVERY_INTERVAL_MS);
    }
  }
}
