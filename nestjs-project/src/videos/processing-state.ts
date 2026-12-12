import type { VideoProcessingAttempt } from './entities/video-processing-attempt.entity';
import type { Video } from './entities/video.entity';
import { MediaProcessingError } from './media-policy';

export const PROCESSING_POLICY = {
  attempts: 3,
  leaseMs: 30_000,
  heartbeatMs: 8_000,
  retryMs: 5_000,
  maintenanceMs: 5_000,
  lockMs: 30_000,
  stalledMs: 10_000,
  maxStalledCount: 1,
};

export type ProcessingPolicy = typeof PROCESSING_POLICY;
export const PROCESSING_OPTIONS = Symbol('PROCESSING_OPTIONS');
export const PROCESSING_QUEUE = Symbol('PROCESSING_QUEUE');

export interface ProcessingFailure {
  code: string;
  message: string;
  retryable: boolean;
}

export const RECOVERY_EXHAUSTED = {
  code: 'PROCESSING_FAILED',
  message:
    'O processamento foi interrompido e esgotou as tentativas. Envie o vídeo novamente.',
  retryable: false,
};

export function describeProcessingFailure(error: unknown): ProcessingFailure {
  if (error instanceof MediaProcessingError) {
    if (error.code === 'CORRUPT_MEDIA')
      return {
        code: 'INVALID_MEDIA',
        message: error.message,
        retryable: false,
      };
    if (error.code === 'UNSUPPORTED_MEDIA')
      return {
        code: 'UNSUPPORTED_FORMAT',
        message: error.message,
        retryable: false,
      };
    if (error.code === 'PLAYBACK_COPY_REQUIRED')
      return {
        code: 'PROCESSING_FAILED',
        message:
          'Não foi possível preparar a cópia necessária para assistir ao vídeo.',
        retryable: true,
      };
  }
  return {
    code: 'PROCESSING_FAILED',
    message:
      'Não foi possível concluir o processamento. Envie o vídeo novamente.',
    retryable: true,
  };
}

export function ownsProcessing(
  video: Pick<Video, 'id' | 'state' | 'version' | 'current_attempt_id'>,
  attempt: Pick<
    VideoProcessingAttempt,
    'id' | 'status' | 'video_id' | 'version' | 'lease_expires_at'
  >,
  now: Date,
): boolean {
  return (
    video.id === attempt.video_id &&
    video.version === attempt.version &&
    video.state === 'processing' &&
    video.current_attempt_id === attempt.id &&
    attempt.status === 'active' &&
    attempt.lease_expires_at > now
  );
}

export function attemptObjectPrefix(
  originalKey: string,
  attemptId: string,
): string {
  const prefix = originalKey.slice(0, originalKey.lastIndexOf('/') + 1);
  return `${prefix}attempts/${attemptId}/`;
}

export function attemptDirectoryPrefix(attemptId: string): string {
  return `attempt-${attemptId}-`;
}
