import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { DomainException } from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import type { UploadPartsDto } from './dto/authorize-upload-parts.dto';
import { VideoUpload } from './entities/video-upload.entity';
import { VideoStorage } from './video-storage';

class UploadPartsException extends DomainException {}

@Injectable()
export class UploadPartsService {
  constructor(
    private readonly db: DataSource,
    private readonly storage: VideoStorage,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async authorize(
    userId: string,
    code: string,
    uploadId: string,
    numbers: number[],
  ): Promise<UploadPartsDto> {
    return await this.db.transaction(async (manager) => {
      const upload = isUUID(uploadId)
        ? await manager
            .getRepository(VideoUpload)
            .createQueryBuilder('upload')
            .innerJoinAndSelect('upload.video', 'video')
            .innerJoin('video.channel', 'channel')
            .where('upload.id = :uploadId', { uploadId })
            .andWhere('video.code = :code AND channel.user_id = :userId', {
              code,
              userId,
            })
            .andWhere('upload.version = video.version')
            .setLock('pessimistic_write', undefined, ['upload'])
            .getOne()
        : null;
      if (!upload)
        throw new UploadPartsException(
          'VIDEO_NOT_FOUND',
          404,
          'Video or upload session not found',
        );

      this.checkExpiration(upload.expires_at);
      if (upload.phase !== 'open' || upload.video.state !== 'draft') {
        throw new UploadPartsException(
          'UPLOAD_FINALIZING',
          409,
          'Upload is no longer open',
        );
      }
      const { multipart_id: multipartId, original_key: key } = upload;
      if (!multipartId) {
        throw new UploadPartsException(
          'STORAGE_UNAVAILABLE',
          503,
          'Repeat the original request to initialize this upload',
        );
      }

      const size = Number(upload.expected_bytes);
      const partSize = this.config.partBytes;
      if (numbers.some((number) => number > Math.ceil(size / partSize))) {
        throw new UploadPartsException(
          'VALIDATION_ERROR',
          400,
          'Part number exceeds the declared upload size',
        );
      }

      // Use the same session lock that completion will take when reserving the manifest.
      const received = await this.storageRequest(() =>
        this.storage.listParts(key, multipartId),
      );
      const byNumber = new Map(
        received.map((part) => [part.number, part.sizeBytes]),
      );
      const missing = numbers.filter(
        (number) =>
          byNumber.get(number) !==
          Math.min(partSize, size - (number - 1) * partSize),
      );

      this.checkExpiration(upload.expires_at);
      const signingDate = new Date(Math.floor(Date.now() / 1000) * 1000);
      const expiresIn = Math.min(
        this.config.linkSeconds,
        Math.floor(
          (upload.expires_at.getTime() - signingDate.getTime()) / 1000,
        ),
      );
      if (missing.length && expiresIn < 1) {
        throw new UploadPartsException(
          'UPLOAD_EXPIRED',
          410,
          'Upload session has expired',
        );
      }
      const expiresAt = new Date(
        signingDate.getTime() + expiresIn * 1000,
      ).toISOString();
      const pending = await this.storageRequest(() =>
        Promise.all(
          missing.map(async (number) => ({
            number,
            putUrl: await this.storage.signPart(key, multipartId, number, {
              expiresIn,
              signingDate,
            }),
            expiresAt,
          })),
        ),
      );
      return {
        received,
        pending,
        sessionExpiresAt: upload.expires_at.toISOString(),
      };
    });
  }

  private checkExpiration(expiresAt: Date): void {
    if (expiresAt.getTime() <= Date.now()) {
      throw new UploadPartsException(
        'UPLOAD_EXPIRED',
        410,
        'Upload session has expired',
      );
    }
  }

  private async storageRequest<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error: unknown) {
      throw Object.assign(
        new UploadPartsException(
          'STORAGE_UNAVAILABLE',
          503,
          'Video storage is temporarily unavailable',
        ),
        { cause: error },
      );
    }
  }
}
