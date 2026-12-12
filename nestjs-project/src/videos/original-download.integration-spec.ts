import { createHash } from 'node:crypto';
import {
  createVideoPlaybackFixture,
  makePlaybackSamples,
} from '../test/video-playback-fixture';
import { VideoAccessService } from './video-access.service';

async function inspectStream(response: Response) {
  if (!response.body) throw new Error('Missing download body');
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let bytes = 0;
  let chunks = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      hash.update(value);
      bytes += value.byteLength;
      chunks++;
    }
    return { bytes, chunks, sha256: hash.digest('hex') };
  } finally {
    reader.releaseLock();
  }
}

describe('original download from MinIO', () => {
  let fixture: Awaited<ReturnType<typeof createVideoPlaybackFixture>>;
  let samples: Awaited<ReturnType<typeof makePlaybackSamples>>;

  beforeAll(async () => {
    fixture = await createVideoPlaybackFixture(60);
    samples = await makePlaybackSamples();
  }, 20_000);

  afterAll(async () => {
    await fixture?.close();
  });

  it.each(['original', 'prepared-copy'] as const)(
    'verifies the uploaded original incrementally (%s)',
    async (mode) => {
      const { channel, user } = await fixture.owner();
      const original =
        mode === 'original' ? samples.progressive : samples.original;
      const copy = mode === 'prepared-copy' ? samples.progressive : undefined;
      const expected = {
        bytes: original.length,
        sha256: createHash('sha256').update(original).digest('hex'),
      };
      const copyHash = copy && createHash('sha256').update(copy).digest('hex');
      if (copyHash) expect(copyHash).not.toBe(expected.sha256);
      const video = await fixture.seed(channel.id, original, copy);
      const { url } = await fixture.app
        .get(VideoAccessService)
        .issue(user.id, video.code, 'download');

      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="video-${video.code}.mp4"`,
      );
      const observed = await inspectStream(response);
      expect(observed).toMatchObject(expected);
      expect(observed.chunks).toBeGreaterThan(1);
      if (copyHash) expect(observed.sha256).not.toBe(copyHash);
      console.info('original-download-stream', {
        mode,
        ...observed,
        playbackCopySha256: copyHash,
      });
    },
    15_000,
  );
});
