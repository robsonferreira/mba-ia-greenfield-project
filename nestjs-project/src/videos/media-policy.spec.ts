import {
  inspectMedia,
  MediaProcessingError,
  type MediaProbe,
} from './media-policy';

const h264 = {
  index: 0,
  codec_type: 'video',
  codec_name: 'h264',
  width: 320,
  height: 180,
};
const aac = { index: 1, codec_type: 'audio', codec_name: 'aac' };
const mp4 = {
  duration: '2.125',
  format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
  tags: { major_brand: 'isom' },
};

describe('inspectMedia', () => {
  it.each([false, true])(
    'normalizes an MP4 with AAC present = %s',
    (hasAudio) => {
      const streams = hasAudio ? [h264, aac] : [h264];
      expect(inspectMedia({ format: mp4, streams })).toEqual({
        videoIndex: 0,
        audioIndexes: hasAudio ? [1] : [],
        metadata: {
          format: 'mp4',
          durationMs: 2125,
          width: 320,
          height: 180,
          videoCodec: 'h264',
          audioCodec: hasAudio ? 'aac' : null,
        },
      });
    },
  );

  it.each<MediaProbe>([
    { format: { ...mp4, tags: { major_brand: 'qt  ' } }, streams: [h264] },
    { format: mp4, streams: [{ ...h264, codec_name: 'av1' }] },
    { format: mp4, streams: [h264, { ...aac, codec_name: 'opus' }] },
    { format: mp4, streams: [{ ...h264, disposition: { attached_pic: 1 } }] },
  ])('rejects unsupported containers or tracks permanently', (probe) => {
    expect(() => inspectMedia(probe)).toThrow(
      expect.objectContaining({
        code: 'UNSUPPORTED_MEDIA',
        retryable: false,
      }) as Error,
    );
  });

  it('rejects incomplete metadata permanently', () => {
    expect(() =>
      inspectMedia({ format: { ...mp4, duration: 'N/A' }, streams: [h264] }),
    ).toThrow(
      expect.objectContaining({
        code: 'CORRUPT_MEDIA',
        retryable: false,
      }) as Error,
    );
  });

  it.each([
    'INSUFFICIENT_DISK',
    'WORKER_BUSY',
    'MEDIA_RETRY',
    'PLAYBACK_COPY_REQUIRED',
  ] as const)('marks %s as retryable', (code) =>
    expect(new MediaProcessingError(code, 'failure').retryable).toBe(true),
  );
});
