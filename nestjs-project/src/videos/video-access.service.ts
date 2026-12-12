import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { DomainException } from '../common/exceptions/domain.exception';
import videoConfig from '../config/video.config';
import { OwnedVideoRepository } from './owned-video.repository';
import { VideoStorage } from './video-storage';

class VideoAccessException extends DomainException {}

const accessModes = {
  playback: {
    key: 'playback_key',
    notReady: 'O vídeo ainda não está pronto para reprodução.',
    unavailable: 'O arquivo para reprodução está temporariamente indisponível.',
  },
  download: {
    key: 'original_key',
    notReady: 'O vídeo ainda não está pronto para download.',
    unavailable: 'O arquivo original está temporariamente indisponível.',
  },
} as const;

interface SignedVideoLink {
  url: string;
  expiresAt: string;
}

@Injectable()
export class VideoAccessService {
  constructor(
    private readonly videos: OwnedVideoRepository,
    private readonly storage: VideoStorage,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async issue(
    userId: string,
    code: string,
    mode: keyof typeof accessModes,
  ): Promise<SignedVideoLink> {
    const access = accessModes[mode];
    const video = await this.videos.find(userId, code, {
      code: true,
      state: true,
      [access.key]: true,
    });
    if (video.state !== 'ready') {
      throw new VideoAccessException('VIDEO_NOT_READY', 409, access.notReady);
    }

    try {
      const key = video[access.key];
      if (!key || !(await this.storage.objectSize(key))) {
        throw new Error('Video object is unavailable');
      }
      // SigV4 uses whole seconds for its signing timestamp.
      const signingDate = new Date(Math.floor(Date.now() / 1000) * 1000);
      const url = await this.storage.signRead(key, {
        signingDate,
        contentType: 'video/mp4',
        contentDisposition:
          mode === 'download' ? this.attachment(video.code) : undefined,
      });
      const expiresAt = new Date(
        signingDate.getTime() + this.config.linkSeconds * 1000,
      );
      return { url, expiresAt: expiresAt.toISOString() };
    } catch {
      throw new VideoAccessException(
        'STORAGE_UNAVAILABLE',
        503,
        access.unavailable,
      );
    }
  }

  private attachment(code: string): string {
    const suffix =
      code.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'original';
    return `attachment; filename="video-${suffix}.mp4"`;
  }
}
