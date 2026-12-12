import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { DataSource, QueryFailedError } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { DomainException } from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import type { CreateVideoDto } from './dto/create-video.dto';
import type { VideoDraftDto } from './dto/video-draft.dto';
import { VideoUpload } from './entities/video-upload.entity';
import { Video } from './entities/video.entity';
import { VideoCode } from './video-code';
import { VideoStorage } from './video-storage';

const MAX_CODE_ATTEMPTS = 5;

class StartUploadException extends DomainException {}

interface Reservation {
  created: boolean;
  code: string;
  upload: VideoUpload;
}

@Injectable()
export class StartUploadService {
  constructor(
    private readonly db: DataSource,
    private readonly codes: VideoCode,
    private readonly storage: VideoStorage,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async start(
    userId: string,
    idempotencyKey: string | undefined,
    input: CreateVideoDto,
  ): Promise<{ created: boolean; draft: VideoDraftDto }> {
    if (
      !idempotencyKey ||
      !/^[!-~]{1,255}$/.test(idempotencyKey) ||
      idempotencyKey.includes(',')
    ) {
      throw new StartUploadException(
        'VALIDATION_ERROR',
        400,
        'Provide one Idempotency-Key of 1 to 255 visible ASCII characters without commas',
      );
    }
    if (input.sizeBytes > this.config.maxBytes) {
      throw new StartUploadException(
        'VIDEO_TOO_LARGE',
        413,
        'Declared size exceeds the video upload limit',
      );
    }

    const channel = await this.db
      .getRepository(Channel)
      .findOneBy({ user_id: userId });
    if (!channel) {
      throw new StartUploadException(
        'CHANNEL_NOT_FOUND',
        404,
        'No channel found for the authenticated user',
      );
    }
    const reservation = await this.reserve(channel.id, idempotencyKey, input);

    // Only initialize after the reservation transaction has committed.
    if (
      !reservation.upload.multipart_id &&
      reservation.upload.expires_at > new Date()
    ) {
      await this.initializeMultipart(reservation.upload.id);
    }
    return {
      created: reservation.created,
      draft: {
        code: reservation.code,
        videoUrl: `/videos/${reservation.code}`,
        state: 'draft',
        uploadId: reservation.upload.id,
        partSizeBytes: this.config.partBytes,
        sessionExpiresAt: reservation.upload.expires_at.toISOString(),
      },
    };
  }

  private async reserve(
    channelId: string,
    key: string,
    input: CreateVideoDto,
  ): Promise<Reservation> {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([input.title, input.sizeBytes]))
      .digest('hex');
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      try {
        return await this.db.transaction(async (manager) => {
          const uploads = manager.getRepository(VideoUpload);
          const existing = await uploads.findOne({
            where: { channel_id: channelId, idempotency_key: key },
            relations: { video: true },
          });
          if (existing) {
            if (existing.request_fingerprint !== fingerprint) {
              throw new StartUploadException(
                'IDEMPOTENCY_CONFLICT',
                409,
                'This key already refers to a different upload request',
              );
            }
            return {
              created: false,
              code: existing.video.code,
              upload: existing,
            };
          }

          const video = await manager.getRepository(Video).save({
            channel_id: channelId,
            code: await this.codes.next(),
            title: input.title,
          });
          const upload = await uploads.save({
            video_id: video.id,
            video,
            channel_id: channelId,
            version: video.version,
            idempotency_key: key,
            request_fingerprint: fingerprint,
            expected_bytes: String(input.sizeBytes),
            original_key: `channels/${channelId}/videos/${video.id}/${video.version}/original`,
            expires_at: new Date(
              Date.now() + this.config.sessionSeconds * 1000,
            ),
          });
          return { created: true, code: video.code, upload };
        });
      } catch (error) {
        if (!(error instanceof QueryFailedError)) throw error;
        const driver = error.driverError as {
          code?: string;
          constraint?: string;
        };
        if (
          driver.code !== '23505' ||
          !['uq_videos_code', 'uq_video_uploads_idempotency'].includes(
            driver.constraint ?? '',
          )
        ) {
          throw error;
        }
      }
    }
    throw new StartUploadException(
      'VIDEO_CODE_UNAVAILABLE',
      503,
      'Could not reserve a public video code',
    );
  }

  private async initializeMultipart(uploadId: string): Promise<void> {
    await this.db.transaction(async (manager) => {
      const uploads = manager.getRepository(VideoUpload);
      const upload = await uploads.findOneOrFail({
        where: { id: uploadId },
        lock: { mode: 'pessimistic_write' },
      });
      if (upload.multipart_id || upload.expires_at <= new Date()) return;

      let multipartId: string;
      try {
        multipartId = await this.storage.recoverOrCreateMultipart(
          upload.original_key,
        );
      } catch (error: unknown) {
        throw Object.assign(
          new StartUploadException(
            'STORAGE_UNAVAILABLE',
            503,
            'Video storage is temporarily unavailable',
          ),
          { cause: error },
        );
      }
      await uploads.update(upload.id, { multipart_id: multipartId });
    });
  }
}
