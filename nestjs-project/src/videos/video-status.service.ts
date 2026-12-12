import { Injectable } from '@nestjs/common';
import type {
  ReadyVideoStatusDto,
  VideoStatusDto,
} from './dto/video-status.dto';
import { OwnedVideoRepository } from './owned-video.repository';

@Injectable()
export class VideoStatusService {
  constructor(private readonly videos: OwnedVideoRepository) {}

  async find(userId: string, code: string): Promise<VideoStatusDto> {
    const video = await this.videos.find(userId, code, {
      code: true,
      title: true,
      state: true,
      duration_ms: true,
      metadata: true,
      error_code: true,
      error_message: true,
    });

    const summary = { code: video.code, title: video.title };
    switch (video.state) {
      case 'draft':
      case 'processing':
        return { ...summary, state: video.state };
      case 'ready': {
        if (!video.duration_ms || !video.metadata) {
          throw new Error('Ready video has incomplete metadata');
        }
        const path = `/videos/${encodeURIComponent(video.code)}`;
        return {
          ...summary,
          state: video.state,
          durationMs: Number(video.duration_ms),
          metadata: this.publicMetadata(video.metadata),
          playbackLinksPath: `${path}/playback-links`,
          downloadLinksPath: `${path}/download-links`,
        };
      }
      case 'error':
        if (!video.error_code || !video.error_message) {
          throw new Error('Failed video has no recorded reason');
        }
        return {
          ...summary,
          state: video.state,
          error: { code: video.error_code, message: video.error_message },
        };
    }
  }

  private publicMetadata(
    metadata: Record<string, unknown>,
  ): ReadyVideoStatusDto['metadata'] {
    const { format, durationMs, width, height, videoCodec, audioCodec } =
      metadata;
    return {
      format: typeof format === 'string' ? format : undefined,
      durationMs: typeof durationMs === 'number' ? durationMs : undefined,
      width: typeof width === 'number' ? width : undefined,
      height: typeof height === 'number' ? height : undefined,
      videoCodec: typeof videoCodec === 'string' ? videoCodec : undefined,
      audioCodec:
        typeof audioCodec === 'string' || audioCodec === null
          ? audioCodec
          : undefined,
    };
  }
}
