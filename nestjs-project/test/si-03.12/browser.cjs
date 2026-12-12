const { chromium } = require('playwright-core');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');

async function frame(page, position, url) {
  return await page.evaluate(async ({ position, url }) => {
    const video = document.querySelector('video');
    if (url) {
      video.src = url;
      video.load();
    }
    if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
      await new Promise((resolve, reject) => {
        video.addEventListener('loadedmetadata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('Cannot load media')), { once: true });
      });
    }
    if (position) video.currentTime = position;
    return await new Promise((resolve, reject) => {
      let callback;
      const timeout = setTimeout(() => {
        video.cancelVideoFrameCallback(callback);
        reject(new Error('No frame at requested position'));
      }, 8_000);
      const present = (_now, metadata) => {
        if (Math.abs(metadata.mediaTime - position) > 0.35) {
          callback = video.requestVideoFrameCallback(present);
          return;
        }
        clearTimeout(timeout);
        video.pause();
        resolve({ seconds: metadata.mediaTime, displayTimeMs: metadata.expectedDisplayTime });
      };
      callback = video.requestVideoFrameCallback(present);
      void video.play().catch(reject);
    });
  }, { position, url });
}

async function observe(browser, pageOrigin, link) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const network = await context.newCDPSession(page);
    const requests = new Map();
    network.on('Network.requestWillBeSent', ({ requestId, request }) => {
      if (request.url !== link.url) return;
      const range = request.headers.Range ?? request.headers.range;
      requests.set(requestId, { range, bytes: 0 });
    });
    network.on('Network.responseReceived', ({ requestId, response }) => {
      const request = requests.get(requestId);
      if (request) {
        request.status = response.status;
        request.contentRange = response.headers['Content-Range'] ?? response.headers['content-range'];
      }
    });
    network.on('Network.dataReceived', ({ requestId, dataLength }) => {
      const request = requests.get(requestId);
      if (request) request.bytes += dataLength;
    });
    await network.send('Network.enable');
    await network.send('Network.setCacheDisabled', { cacheDisabled: true });
    await network.send('Network.emulateNetworkConditions', {
      offline: false, latency: 70, downloadThroughput: 448 * 1024, uploadThroughput: 448 * 1024,
    });
    await page.goto(pageOrigin, { timeout: 5_000 });
    const first = await frame(page, 0, link.url);
    const initial = [...requests.values()];
    const range = initial.find((request) => request.status === 206 && request.range === 'bytes=0-');
    const totalBytes = Number(range?.contentRange?.split('/').at(-1));
    const received = initial.reduce((bytes, request) => bytes + request.bytes, 0);
    if (!(received > 0 && received < totalBytes)) throw new Error('No partial first-frame evidence');
    const initialIds = new Set(requests.keys());
    const seek = await frame(page, 8);
    const seekRange = [...requests].find(
      ([id, request]) => !initialIds.has(id) && request.status === 206 && /^bytes=[1-9]/.test(request.range),
    )?.[1];
    if (!seekRange) throw new Error('No second byte range after seeking');
    return {
      object: new URL(link.url).pathname,
      totalBytes, firstFrameBytes: received, first, seek,
      seekRequest: seekRange.range, seekContentRange: seekRange.contentRange,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const [, , ownerFile, ...codes] = process.argv;
  const { token } = JSON.parse(await readFile(ownerFile, 'utf8'));
  const page = createServer((_, response) => response
    .writeHead(200, { 'Content-Type': 'text/html' })
    .end('<!doctype html><video muted playsinline width="640" height="360"></video>'));
  await new Promise((resolve) => page.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--disable-dev-shm-usage'] });
  try {
    for (const code of codes) {
      if (!/^[A-Za-z\d]{12}$/.test(code)) throw new Error('Unexpected video code');
      const response = await fetch(`http://127.0.0.1:13000/videos/${code}/playback-links`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status !== 200) throw new Error(`API status ${response.status}`);
      const result = await observe(browser, `http://127.0.0.1:${page.address().port}`, await response.json());
      console.log(JSON.stringify({ code, ...result }));
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => page.close(resolve));
  }
}

main().catch((error) => {
  console.error(error.name, 'Browser evidence failed');
  process.exit(1);
});
