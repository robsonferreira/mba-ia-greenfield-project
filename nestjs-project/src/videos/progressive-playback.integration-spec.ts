import { createServer, type Server } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright-core';
import {
  createVideoPlaybackFixture,
  makePlaybackSamples,
  waitForPlaybackExpiration,
} from '../test/video-playback-fixture';
import type { PlaybackLinkDto } from './dto/playback-link.dto';

interface Transfer {
  url: string;
  range?: string;
  contentRange?: string;
  contentType?: string;
  status?: number;
  networkError?: string;
  bytes: number;
  requested: number;
}

function header(
  headers: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
  return typeof value === 'string' ? value : undefined;
}

async function recordTransfers(page: Page) {
  const client = await page.context().newCDPSession(page);
  const transfers = new Map<string, Transfer>();
  let requested = 0;
  client.on('Network.requestWillBeSent', ({ requestId, request }) => {
    transfers.set(requestId, {
      url: request.url,
      range: header(request.headers, 'range'),
      bytes: 0,
      requested: ++requested,
    });
  });
  client.on('Network.responseReceived', ({ requestId, response }) => {
    const entry = transfers.get(requestId);
    if (entry) {
      entry.status = response.status;
      entry.contentRange = header(response.headers, 'content-range');
      entry.contentType = header(response.headers, 'content-type');
    }
  });
  client.on('Network.dataReceived', ({ requestId, dataLength }) => {
    const entry = transfers.get(requestId);
    if (entry) entry.bytes += dataLength;
  });
  client.on(
    'Network.loadingFailed',
    ({ requestId, errorText, canceled, corsErrorStatus }) => {
      const entry = transfers.get(requestId);
      if (entry && !canceled)
        entry.networkError = corsErrorStatus?.corsError ?? errorText;
    },
  );
  await client.send('Network.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  await client.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 70,
    downloadThroughput: 448 * 1024,
    uploadThroughput: 448 * 1024,
  });
  return {
    forUrl(url: string): Transfer[] {
      return [...transfers.values()].filter((entry) => entry.url === url);
    },
    mark(): number {
      return requested;
    },
  };
}

async function showFrame(page: Page, position: number, url?: string) {
  return await page.evaluate(
    async ({ position, url }) => {
      const video = document.querySelector('video');
      if (!video) throw new Error('Missing video element');
      if (url) {
        video.src = url;
        video.load();
      }

      if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
        await new Promise<void>((resolve, reject) => {
          const loaded = () => resolve();
          const failed = () =>
            reject(
              new Error(`Cannot load video metadata: ${video.error?.code}`),
            );
          video.addEventListener('loadedmetadata', loaded, { once: true });
          video.addEventListener('error', failed, { once: true });
        });
      }

      if (position > 0) video.currentTime = position;
      return await new Promise<{
        mediaTime: number;
        displayTimeMs: number;
        width: number;
        height: number;
      }>((resolve, reject) => {
        let callback = 0;
        const timeout = setTimeout(() => {
          video.cancelVideoFrameCallback(callback);
          reject(
            new Error(
              `No displayed frame at ${position}; currentTime=${video.currentTime}, error=${video.error?.code}`,
            ),
          );
        }, 8_000);
        const presented: VideoFrameRequestCallback = (_now, frame) => {
          if (Math.abs(frame.mediaTime - position) > 0.35) {
            callback = video.requestVideoFrameCallback(presented);
            return;
          }
          clearTimeout(timeout);
          video.pause();
          resolve({
            mediaTime: frame.mediaTime,
            displayTimeMs: frame.expectedDisplayTime,
            width: frame.width,
            height: frame.height,
          });
        };
        callback = video.requestVideoFrameCallback(presented);
        void video.play().catch((error: unknown) => {
          clearTimeout(timeout);
          video.cancelVideoFrameCallback(callback);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
    },
    { position, url },
  );
}

function requestedOffset(transfer: Transfer): number {
  return Number(transfer.range?.match(/^bytes=(\d+)-/)?.[1] ?? -1);
}

function checkRange(transfer: Transfer, total: number): void {
  const range = transfer.contentRange?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  expect(transfer.status).toBe(206);
  expect(transfer.contentType).toBe('video/mp4');
  expect(range).not.toBeNull();
  expect(Number(range?.[1])).toBe(requestedOffset(transfer));
  expect(Number(range?.[2])).toBeLessThan(total);
  expect(Number(range?.[3])).toBe(total);
}

describe('progressive playback in Docker Chromium', () => {
  let fixture: Awaited<ReturnType<typeof createVideoPlaybackFixture>>;
  let samples: Awaited<ReturnType<typeof makePlaybackSamples>>;
  let browser: Browser;
  let pageServer: Server;
  let pageUrl: string;

  beforeAll(async () => {
    fixture = await createVideoPlaybackFixture(12);
    samples = await makePlaybackSamples();
    pageServer = createServer((_request, response) => {
      response
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          '<!doctype html><title>Playback test</title><video muted playsinline width="640" height="360"></video>',
        );
    });
    await new Promise<void>((resolve, reject) => {
      pageServer.once('error', reject);
      pageServer.listen(0, '0.0.0.0', () => {
        pageServer.removeListener('error', reject);
        resolve();
      });
    });
    const address = pageServer.address();
    if (!address || typeof address === 'string')
      throw new Error('Expected HTTP test page');
    pageUrl = `http://nestjs-api:${address.port}/`;
    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--disable-dev-shm-usage', '--no-proxy-server'],
    });
  }, 25_000);

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        if (pageServer?.listening) {
          await new Promise<void>((resolve, reject) => {
            pageServer.close((error) => (error ? reject(error) : resolve()));
          });
        }
      } finally {
        await fixture?.close();
      }
    }
  });

  it.each(['original', 'prepared-copy'] as const)(
    'displays a frame before full transfer, seeks and resumes after renewal (%s)',
    async (variant) => {
      const { channel, user } = await fixture.owner();
      const video =
        variant === 'original'
          ? await fixture.seed(channel.id, samples.progressive)
          : await fixture.seed(
              channel.id,
              samples.original,
              samples.progressive,
            );
      const path = `/videos/${video.code}/playback-links`;
      const context = await browser.newContext({ serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        const transport = await recordTransfers(page);
        const before = await fixture.http('post', path, user).expect(200);
        const firstLink = before.body as PlaybackLinkDto;
        await page.goto(pageUrl);
        expect(
          await page
            .locator('video')
            .evaluate((el: HTMLVideoElement) =>
              el.canPlayType('video/mp4; codecs="avc1.42C01E"'),
            ),
        ).toMatch(/maybe|probably/);

        const firstFrame = await showFrame(page, 0, firstLink.url).catch(
          (error: unknown) => {
            const diagnostics = transport
              .forUrl(firstLink.url)
              .map(({ status, range, contentType, networkError, bytes }) => ({
                status,
                range,
                contentType,
                networkError,
                bytes,
              }));
            throw new Error(
              `Initial browser playback failed: ${String(error)} ${JSON.stringify(diagnostics)}`,
            );
          },
        );
        const initial = transport.forUrl(firstLink.url);
        const bytesAtFirstFrame = initial.reduce(
          (bytes, transfer) => bytes + transfer.bytes,
          0,
        );
        const firstRange = initial.find(
          (transfer) =>
            requestedOffset(transfer) === 0 && transfer.status === 206,
        );
        if (!firstRange)
          throw new Error('No initial HTTP Range response from MinIO');
        checkRange(firstRange, video.playback.length);
        expect(firstFrame).toMatchObject({ width: 640, height: 360 });
        expect(bytesAtFirstFrame).toBeGreaterThan(0);
        expect(bytesAtFirstFrame).toBeLessThan(video.playback.length);

        const mark = transport.mark();
        const target = 8;
        const seekFrame = await showFrame(page, target);
        const seekRange = transport
          .forUrl(firstLink.url)
          .find(
            (transfer) =>
              transfer.requested > mark &&
              requestedOffset(transfer) > 0 &&
              transfer.status === 206,
          );
        if (!seekRange)
          throw new Error('Seeking did not query a new non-zero byte range');
        checkRange(seekRange, video.playback.length);
        expect(Math.abs(seekFrame.mediaTime - target)).toBeLessThan(0.35);

        const saved = seekFrame.mediaTime;
        await waitForPlaybackExpiration(firstLink);
        const offset = requestedOffset(seekRange);
        // Open a new HTTP request because the media element can retain buffered
        // bytes while paused. The renewed link is then exercised on the element.
        const rejected = await context.request.get(firstLink.url, {
          headers: { Range: `bytes=${offset}-${offset + 1023}` },
          timeout: 6_000,
        });
        expect(rejected.status()).toBe(403);

        const renewed = await fixture.http('post', path, user).expect(200);
        const secondLink = renewed.body as PlaybackLinkDto;
        expect(secondLink.url).not.toBe(firstLink.url);
        const resumed = await showFrame(page, saved, secondLink.url);
        expect(Math.abs(resumed.mediaTime - saved)).toBeLessThan(0.35);
        const resumedRange = transport
          .forUrl(secondLink.url)
          .find(
            (transfer) =>
              requestedOffset(transfer) > 0 && transfer.status === 206,
          );
        if (!resumedRange)
          throw new Error(
            'Renewed playback did not read the saved position from MinIO',
          );
        checkRange(resumedRange, video.playback.length);

        console.info('progressive-playback', {
          variant,
          totalBytes: video.playback.length,
          bytesAtFirstFrame,
          firstFrameSeconds: firstFrame.mediaTime,
          firstFrameDisplayTimeMs: firstFrame.displayTimeMs,
          seekSeconds: target,
          seekFrameSeconds: seekFrame.mediaTime,
          seekRange: seekRange.contentRange,
          expiredStatus: rejected.status(),
          resumedSeconds: resumed.mediaTime,
          resumedRange: resumedRange.contentRange,
        });
      } finally {
        await context.close();
      }
    },
    40_000,
  );
});
