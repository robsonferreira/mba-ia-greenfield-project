import type { ListPartsCommandInput } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { createStartUploadFixture } from '../test/start-upload-fixture';
import { VideoUpload } from './entities/video-upload.entity';
import { StartUploadService } from './start-upload.service';
import { UploadPartsService } from './upload-parts.service';

describe('Upload parts (PostgreSQL and MinIO)', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;
  beforeAll(async () => {
    fixture = await createStartUploadFixture({ internalPutUrls: true });
  });
  afterAll(async () => {
    await fixture?.close();
  });

  it('pages the real inventory and returns only requested missing parts', async () => {
    const { user } = await fixture.owner();
    const start = fixture.app.get(StartUploadService);
    const parts = fixture.app.get(UploadPartsService);
    const { draft } = await start.start(user.id, randomUUID(), {
      title: 'Paged',
      sizeBytes: 32 * 1024 * 1024 + 1024,
    });
    const markers: (string | undefined)[] = [];
    fixture.storage.client.middlewareStack.add(
      (next, context) => async (args) => {
        if (context.commandName === 'ListPartsCommand') {
          const input = args.input as ListPartsCommandInput;
          markers.push(input.PartNumberMarker);
          input.MaxParts = 1;
        }
        return await next(args);
      },
      { name: 'onePartPerPage', step: 'initialize' },
    );
    try {
      const { pending } = await parts.authorize(
        user.id,
        draft.code,
        draft.uploadId,
        [1, 3],
      );
      const received = await Promise.all(
        pending.map(async ({ number, putUrl }) => {
          const payload = new Uint8Array(
            number === 1 ? draft.partSizeBytes : 1024,
          );
          const response = await fetch(putUrl, {
            method: 'PUT',
            body: payload,
          });
          expect(response.status).toBe(200);
          return {
            number,
            sizeBytes: payload.length,
            etag: response.headers.get('etag'),
          };
        }),
      );
      markers.length = 0;
      const resumed = await parts.authorize(
        user.id,
        draft.code,
        draft.uploadId,
        [2],
      );
      expect(markers).toEqual([undefined, '1']);
      expect(resumed.received).toEqual(received);
      expect(resumed.pending.map(({ number }) => number)).toEqual([2]);
    } finally {
      fixture.storage.client.middlewareStack.remove('onePartPerPage');
    }
  });

  it('caps the signed PUT expiration at the session deadline', async () => {
    const { user } = await fixture.owner();
    const { draft } = await fixture.app
      .get(StartUploadService)
      .start(user.id, randomUUID(), { title: 'Expiring', sizeBytes: 1024 });
    const expires = new Date(Date.now() + 60_000);
    await fixture.db
      .getRepository(VideoUpload)
      .update(draft.uploadId, { expires_at: expires });
    const { pending, sessionExpiresAt } = await fixture.app
      .get(UploadPartsService)
      .authorize(user.id, draft.code, draft.uploadId, [1]);
    const signed = new URL(pending[0].putUrl);
    const seconds = Number(signed.searchParams.get('X-Amz-Expires'));
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(Date.parse(pending[0].expiresAt)).toBeLessThanOrEqual(
      Date.parse(sessionExpiresAt),
    );
  });
});
