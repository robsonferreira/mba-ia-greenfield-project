import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import videoConfig from '../src/config/video.config';
import {
  createVideoPlaybackFixture,
  makePlaybackSamples,
  waitForPlaybackExpiration,
} from '../src/test/video-playback-fixture';
import type { PlaybackLinkDto } from '../src/videos/dto/playback-link.dto';
import { Video } from '../src/videos/entities/video.entity';

describe('videos-playback-links', () => {
  let fixture: Awaited<ReturnType<typeof createVideoPlaybackFixture>>;
  let samples: Awaited<ReturnType<typeof makePlaybackSamples>>;
  const sectionBytes = 1_024;

  beforeAll(async () => {
    fixture = await createVideoPlaybackFixture(3);
    samples = await makePlaybackSamples();
  }, 20_000);

  afterAll(async () => {
    await fixture?.close();
  });

  const path = (code: string): string => `/videos/${code}/playback-links`;

  async function link(
    code: string,
    owner: { id: string; email: string },
  ): Promise<PlaybackLinkDto> {
    const response = await fixture.http('post', path(code), owner).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.body as PlaybackLinkDto;
    expect(body).toEqual({
      url: expect.any(String) as string,
      expiresAt: expect.any(String) as string,
    });
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
    expect(new URL(body.url).origin).toBe(
      new URL(videoConfig().storage.endpoint).origin,
    );
    return body;
  }

  async function range(
    url: string,
    bytes: Buffer,
    start: number,
  ): Promise<void> {
    const end = start + sectionBytes - 1;
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}` },
    });
    const part = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(206);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('content-range')).toBe(
      `bytes ${start}-${end}/${bytes.length}`,
    );
    expect(part.length).toBe(sectionBytes);
    expect(part.equals(bytes.subarray(start, end + 1))).toBe(true);
  }

  it('ler-faixas-inicial-e-intermediaria', async () => {
    const { channel, user } = await fixture.owner();
    expect(samples.original.equals(samples.progressive)).toBe(false);
    const original = await fixture.seed(channel.id, samples.progressive);
    const copy = await fixture.seed(
      channel.id,
      samples.original,
      samples.progressive,
    );
    const repo = fixture.db.getRepository(Video);
    for (const video of [original, copy]) {
      const before = await repo.findOneByOrFail({ id: video.id });
      const issued = await link(video.code, user);
      await range(issued.url, video.playback, 0);
      await range(
        issued.url,
        video.playback,
        Math.floor(video.playback.length / 2),
      );
      expect(await repo.findOneByOrFail({ id: video.id })).toEqual(before);
    }
    // A different representation must serve different bytes at an actual requested offset.
    expect(
      samples.original
        .subarray(0, sectionBytes)
        .equals(samples.progressive.subarray(0, sectionBytes)),
    ).toBe(false);
  });

  it('renovar-e-continuar-da-faixa-guardada', async () => {
    const { channel, user } = await fixture.owner();
    const video = await fixture.seed(channel.id, samples.progressive);
    const start = Math.floor(video.playback.length / 2);
    const issued = await link(video.code, user);
    await waitForPlaybackExpiration(issued);
    const expired = await fetch(issued.url, {
      headers: { Range: `bytes=${start}-${start + sectionBytes - 1}` },
    });
    expect(expired.status).toBe(403);
    expect(await expired.text()).toContain('Request has expired');
    const renewed = await link(video.code, user);
    expect(renewed.url).not.toBe(issued.url);
    await range(renewed.url, video.playback, start);
    const status = await fixture
      .http('get', `/videos/${video.code}`, user)
      .expect(200);
    expect(status.body).toMatchObject({ state: 'ready', code: video.code });
  }, 12_000);

  it('recusar-emissao-e-renovacao-por-outra-conta', async () => {
    const { channel, user } = await fixture.owner();
    const { user: other } = await fixture.owner();
    const video = await fixture.seed(channel.id, samples.progressive);
    await fixture.http('post', path(video.code)).expect(401);
    const first = await fixture
      .http('post', path(video.code), other)
      .expect(404);
    expect(first.body).toEqual({
      statusCode: 404,
      error: 'VIDEO_NOT_FOUND',
      message: 'Vídeo não encontrado.',
    });
    await waitForPlaybackExpiration(await link(video.code, user));
    const second = await fixture
      .http('post', path(video.code), other)
      .expect(404);
    expect(second.body).toEqual(first.body);
  }, 12_000);

  it('distinguir-processamento-de-limitacao-do-cliente', async () => {
    const { channel, user } = await fixture.owner();
    const processing = await fixture.seed(
      channel.id,
      samples.original,
      undefined,
      false,
    );
    const ready = await fixture.seed(channel.id, samples.progressive);
    const denied = await fixture
      .http('post', path(processing.code), user)
      .expect(409);
    expect(denied.body).toMatchObject({ error: 'VIDEO_NOT_READY' });
    expect(denied.body).not.toHaveProperty('url');

    // A client without H.264 abandons playback locally and uses the published download path.
    await link(ready.code, user);
    const readyPath = `/videos/${ready.code}`;
    const status = await fixture.http('get', readyPath, user).expect(200);
    expect(status.body).toMatchObject({
      state: 'ready',
      downloadLinksPath: `${readyPath}/download-links`,
    });

    await fixture.storage.client.send(
      new DeleteObjectCommand({
        Bucket: fixture.storage.bucket,
        Key: ready.playbackKey,
      }),
    );
    const unavailable = await fixture
      .http('post', path(ready.code), user)
      .expect(503);
    expect(unavailable.body).toMatchObject({ error: 'STORAGE_UNAVAILABLE' });
    expect(unavailable.body).not.toHaveProperty('url');
  });
});
