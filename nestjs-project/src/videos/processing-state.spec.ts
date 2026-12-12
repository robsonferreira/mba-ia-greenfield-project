import { MediaProcessingError } from './media-policy';
import { describeProcessingFailure, ownsProcessing } from './processing-state';

describe('video processing ownership and outcomes', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  const attempt = {
    id: 'attempt-a',
    video_id: 'video-a',
    version: 2,
    status: 'active',
    lease_expires_at: new Date(now.getTime() + 1),
  };
  const video = {
    id: attempt.video_id,
    version: attempt.version,
    state: 'processing' as const,
    current_attempt_id: attempt.id,
  };

  it('allows the owner while its lease is valid', () => {
    expect(ownsProcessing(video, attempt, now)).toBe(true);
  });

  it('rejects a superseded, expired, obsolete or terminal attempt', () => {
    expect(
      ownsProcessing(
        { ...video, current_attempt_id: 'attempt-b' },
        attempt,
        now,
      ),
    ).toBe(false);
    expect(ownsProcessing(video, attempt, attempt.lease_expires_at)).toBe(
      false,
    );
    expect(ownsProcessing({ ...video, version: 3 }, attempt, now)).toBe(false);
    expect(ownsProcessing({ ...video, state: 'ready' }, attempt, now)).toBe(
      false,
    );
    expect(
      ownsProcessing(video, { ...attempt, status: 'abandoned' }, now),
    ).toBe(false);
  });

  it.each([
    ['CORRUPT_MEDIA', 'INVALID_MEDIA', false],
    ['UNSUPPORTED_MEDIA', 'UNSUPPORTED_FORMAT', false],
    ['PLAYBACK_COPY_REQUIRED', 'PROCESSING_FAILED', true],
    ['INSUFFICIENT_DISK', 'PROCESSING_FAILED', true],
  ] as const)('maps %s to %s with retryable = %s', (error, code, retryable) => {
    expect(
      describeProcessingFailure(new MediaProcessingError(error, 'Motivo')),
    ).toMatchObject({ code, retryable });
  });
});
