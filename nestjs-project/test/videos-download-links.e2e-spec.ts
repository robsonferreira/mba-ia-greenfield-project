import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import videoConfig from '../src/config/video.config';
import {
  createVideoPlaybackFixture,
  makePlaybackSamples,
  waitForPlaybackExpiration,
} from '../src/test/video-playback-fixture';
import type { DownloadLinkDto } from '../src/videos/dto/download-link.dto';
import { Video } from '../src/videos/entities/video.entity';

const sha256 = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

describe('videos-download-links', () => {
  let fixture: Awaited<ReturnType<typeof createVideoPlaybackFixture>>;
  let samples: Awaited<ReturnType<typeof makePlaybackSamples>>;

  beforeAll(async () => {
    fixture = await createVideoPlaybackFixture(3);
    samples = await makePlaybackSamples();
  }, 20_000);

  afterAll(async () => {
    await fixture?.close();
  });

  const path = (code: string): string => `/videos/${code}/download-links`;

  async function issue(
    code: string,
    owner: { id: string; email: string },
  ): Promise<DownloadLinkDto> {
    const response = await fixture.http('post', path(code), owner).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.body as DownloadLinkDto;
    expect(body).toEqual({
      url: expect.any(String) as string,
      expiresAt: expect.any(String) as string,
    });
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
    const url = new URL(body.url);
    expect(url.origin).toBe(new URL(videoConfig().storage.endpoint).origin);
    expect(Date.parse(body.expiresAt)).toBeLessThanOrEqual(Date.now() + 3_000);
    return body;
  }

  async function download(code: string, url: string): Promise<Buffer> {
    const response = await fetch(url);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="video-${code}.mp4"`,
    );
    expect(Number(response.headers.get('content-length'))).toBe(bytes.length);
    return bytes;
  }

  it('baixar-o-original-nos-dois-modos-de-reproducao', async () => {
    const { channel, user } = await fixture.owner();
    const repo = fixture.db.getRepository(Video);

    // Capture the unmodified input before preparing each object in MinIO.
    const cases = [
      { mode: 'original', original: samples.progressive, copy: undefined },
      {
        mode: 'prepared-copy',
        original: samples.original,
        copy: samples.progressive,
      },
    ] as const;
    for (const { mode, original, copy } of cases) {
      const expected = {
        bytes: Buffer.from(original),
        size: original.length,
        hash: sha256(original),
      };
      const copyHash = copy ? sha256(copy) : undefined;
      if (copyHash) expect(copyHash).not.toBe(expected.hash);

      const video = await fixture.seed(channel.id, original, copy);
      await repo.update(video.id, { title: 'Aula: /fora/..\\ "novo nome"' });
      const before = await repo.findOneByOrFail({ id: video.id });

      const signed = await issue(video.code, user);
      const bytes = await download(video.code, signed.url);

      expect(bytes.length).toBe(expected.size);
      expect(sha256(bytes)).toBe(expected.hash);
      expect(bytes.equals(expected.bytes)).toBe(true);
      if (copyHash) expect(sha256(bytes)).not.toBe(copyHash);
      expect(await repo.findOneByOrFail({ id: video.id })).toEqual(before);
      console.info('original-download-e2e', {
        mode,
        bytes: bytes.length,
        sha256: expected.hash,
        playbackCopySha256: copyHash,
      });
    }

    const processing = await fixture.seed(
      channel.id,
      samples.original,
      undefined,
      false,
    );
    const notReady = await fixture
      .http('post', path(processing.code), user)
      .expect(409);
    expect(notReady.body).toMatchObject({ error: 'VIDEO_NOT_READY' });
    expect(notReady.body).not.toHaveProperty('url');

    const unavailable = await fixture.seed(
      channel.id,
      samples.original,
      samples.progressive,
    );
    await fixture.storage.client.send(
      new DeleteObjectCommand({
        Bucket: fixture.storage.bucket,
        Key: unavailable.originalKey,
      }),
    );
    expect(
      await fixture.storage.objectSize(unavailable.playbackKey),
    ).toBeGreaterThan(0);
    const missing = await fixture
      .http('post', path(unavailable.code), user)
      .expect(503);
    expect(missing.body).toMatchObject({ error: 'STORAGE_UNAVAILABLE' });
    expect(missing.body).not.toHaveProperty('url');
  }, 15_000);

  it('renovar-para-o-mesmo-original', async () => {
    const { channel, user } = await fixture.owner();
    const original = samples.original;
    const expected = { size: original.length, hash: sha256(original) };
    const video = await fixture.seed(channel.id, original, samples.progressive);
    const first = await issue(video.code, user);
    await waitForPlaybackExpiration(first);

    const expired = await fetch(first.url);
    expect(expired.status).toBe(403);
    expect(await expired.text()).toContain('Request has expired');

    const renewed = await issue(video.code, user);
    expect(renewed.url).not.toBe(first.url);
    const bytes = await download(video.code, renewed.url);
    expect(bytes.length).toBe(expected.size);
    expect(sha256(bytes)).toBe(expected.hash);
  }, 12_000);

  it('negar-acesso-ao-original-de-outro-canal', async () => {
    const { channel, user } = await fixture.owner();
    const { user: other } = await fixture.owner();
    const video = await fixture.seed(
      channel.id,
      samples.original,
      samples.progressive,
    );
    const endpoint = path(video.code);
    await fixture.http('post', endpoint).expect(401);
    const first = await fixture.http('post', endpoint, other).expect(404);
    expect(first.body).toEqual({
      statusCode: 404,
      error: 'VIDEO_NOT_FOUND',
      message: 'Vídeo não encontrado.',
    });
    const ownerLink = await issue(video.code, user);
    await waitForPlaybackExpiration(ownerLink);

    const second = await fixture.http('post', endpoint, other).expect(404);
    expect(second.body).toEqual(first.body);

    const unsigned = new URL(
      `/${fixture.storage.bucket}/${video.originalKey}`,
      videoConfig().storage.endpoint,
    );
    expect(await fixture.storage.objectSize(video.originalKey)).toBe(
      samples.original.length,
    );
    const anonymous = await fetch(unsigned);
    expect(anonymous.status).toBe(403);
    expect(anonymous.headers.get('content-type')).toContain('xml');
    expect(anonymous.headers.get('content-disposition')).toBeNull();
    expect(await anonymous.text()).toContain('<Code>AccessDenied</Code>');
  }, 12_000);
});
