import {
  ListPartsCommand,
  type ListPartsCommandInput,
} from '@aws-sdk/client-s3';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import request from 'supertest';
import type { UploadPartsDto } from '../src/videos/dto/authorize-upload-parts.dto';
import type { VideoDraftDto } from '../src/videos/dto/video-draft.dto';
import { VideoUpload } from '../src/videos/entities/video-upload.entity';
import { createStartUploadFixture } from '../src/test/start-upload-fixture';

const PART_BYTES = 16 * 1024 * 1024;
const SMALL_PART = 1024;
const PAGE_MIDDLEWARE = 'listOnePartPerPage';

describe('videos-upload-parts', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;

  beforeAll(async () => {
    fixture = await createStartUploadFixture({
      internalPutUrls: true,
      linkSeconds: 3,
    });
  });
  beforeEach(() => {
    fixture.app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  });
  afterEach(() => {
    fixture.storage.client.middlewareStack.remove(PAGE_MIDDLEWARE);
  });
  afterAll(async () => {
    await fixture?.close();
  });

  function token(user: { id: string; email: string }): string {
    return fixture.app
      .get(JwtService)
      .sign({ sub: user.id, email: user.email });
  }

  async function open(
    bearer: string,
    sizeBytes: number,
  ): Promise<VideoDraftDto> {
    const response = await request(fixture.app.getHttpServer())
      .post('/videos')
      .auth(bearer, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ title: 'Video', sizeBytes })
      .expect(201);
    return response.body as VideoDraftDto;
  }

  function parts(
    bearer: string,
    draft: VideoDraftDto,
    partNumbers: number[],
    code = draft.code,
  ) {
    return request(fixture.app.getHttpServer())
      .post(`/videos/${code}/uploads/${draft.uploadId}/parts`)
      .auth(bearer, { type: 'bearer' })
      .send({ partNumbers });
  }

  async function inventory(
    bearer: string,
    draft: VideoDraftDto,
    numbers: number[],
  ): Promise<UploadPartsDto> {
    const response = await parts(bearer, draft, numbers).expect(200);
    return response.body as UploadPartsDto;
  }

  async function put(url: string | URL, size: number): Promise<string> {
    // Fetch connects directly to the host in the signature. Supertest only carries JSON.
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(size).fill(7),
    });
    expect(response.status).toBe(200);
    const tag = response.headers.get('etag');
    if (!tag) throw new Error('MinIO did not return ETag');
    return tag;
  }

  async function recordedParts(draft: VideoDraftDto) {
    const upload = await fixture.db
      .getRepository(VideoUpload)
      .findOneByOrFail({ id: draft.uploadId });
    if (!upload.multipart_id)
      throw new Error('Missing multipart ID in fixture');
    return await fixture.storage.client.send(
      new ListPartsCommand({
        Bucket: fixture.storage.bucket,
        Key: upload.original_key,
        UploadId: upload.multipart_id,
      }),
    );
  }

  it('retomar-com-o-inventario-do-minio', async () => {
    const bearer = token((await fixture.owner()).user);
    const draft = await open(bearer, 2 * PART_BYTES + SMALL_PART);
    const firstPutHistory: number[] = [];
    const [observed, expired] = await (async () => {
      const firstClient = await inventory(bearer, draft, [1, 2, 3]);
      expect(firstClient.received).toEqual([]);
      expect(firstClient.pending.map(({ number }) => number)).toEqual([
        1, 2, 3,
      ]);
      const sent = await Promise.all(
        firstClient.pending.slice(0, 2).map(async ({ number, putUrl }) => {
          const etag = await put(putUrl, PART_BYTES);
          firstPutHistory.push(number);
          return { number, sizeBytes: PART_BYTES, etag };
        }),
      );
      return [sent, firstClient.pending[2]] as const;
    })();
    expect(firstPutHistory.sort()).toEqual([1, 2]);

    // Only the test observer keeps the old ETags and URL. The resumed client uses the API inventory.
    await setTimeout(
      Math.max(0, Date.parse(expired.expiresAt) - Date.now()) + 1100,
    );
    const refused = await fetch(expired.putUrl, {
      method: 'PUT',
      body: new Uint8Array(SMALL_PART),
    });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toMatch(/expired/i);

    const markers: (string | undefined)[] = [];
    fixture.storage.client.middlewareStack.add(
      (next, context) => async (args) => {
        if (context.commandName === 'ListPartsCommand') {
          const input = args.input as ListPartsCommandInput;
          input.MaxParts = 1;
          markers.push(input.PartNumberMarker);
        }
        return await next(args);
      },
      { name: PAGE_MIDDLEWARE, step: 'initialize' },
    );
    const resumed = await inventory(bearer, draft, [1, 2, 3]);
    expect(markers).toEqual([undefined, '1']);
    expect(resumed.received).toEqual(observed);
    expect(resumed.sessionExpiresAt).toBe(draft.sessionExpiresAt);
    expect(resumed.pending.map(({ number }) => number)).toEqual([3]);
    expect(resumed.pending[0].putUrl).not.toBe(expired.putUrl);
    expect(Date.parse(resumed.pending[0].expiresAt)).toBeGreaterThan(
      Date.now(),
    );
    const resumedPutHistory: number[] = [];
    for (const part of resumed.pending) {
      const etag = await put(part.putUrl, SMALL_PART);
      resumedPutHistory.push(part.number);
      observed.push({ number: part.number, sizeBytes: SMALL_PART, etag });
    }
    const last = await inventory(bearer, draft, [1, 2, 3]);
    expect(resumedPutHistory).toEqual([3]);
    expect(last).toEqual({
      received: observed,
      pending: [],
      sessionExpiresAt: draft.sessionExpiresAt,
    });
  }, 15_000);

  it('autorizar-novamente-parte-com-tamanho-incorreto', async () => {
    const bearer = token((await fixture.owner()).user);
    const draft = await open(bearer, PART_BYTES + SMALL_PART);
    const { pending } = await inventory(bearer, draft, [1, 2]);
    const tags = await Promise.all([
      put(pending[0].putUrl, PART_BYTES),
      put(pending[1].putUrl, 512),
    ]);
    const correction = await inventory(bearer, draft, [1, 2]);
    expect(correction.received).toEqual([
      { number: 1, sizeBytes: PART_BYTES, etag: tags[0] },
      { number: 2, sizeBytes: 512, etag: tags[1] },
    ]);
    expect(correction.pending.map(({ number }) => number)).toEqual([2]);
    const correctedTag = await put(correction.pending[0].putUrl, SMALL_PART);
    const final = await inventory(bearer, draft, [1, 2]);
    expect(final.pending).toEqual([]);
    expect(final.received).toEqual([
      { number: 1, sizeBytes: PART_BYTES, etag: tags[0] },
      { number: 2, sizeBytes: SMALL_PART, etag: correctedTag },
    ]);
  });

  it('conferir-dono-validade-e-escopo-da-assinatura', async () => {
    const owner = token((await fixture.owner()).user);
    const other = token((await fixture.owner()).user);
    const draft = await open(owner, SMALL_PART);
    const expired = await open(owner, SMALL_PART);
    const foreign = await open(other, SMALL_PART);
    const sessions = fixture.db.getRepository(VideoUpload);
    await sessions.update(expired.uploadId, {
      expires_at: new Date(Date.now() - 1000),
    });

    for (const response of [
      await parts(other, draft, [1]).expect(404),
      await parts(owner, foreign, [1], draft.code).expect(404),
    ]) {
      expect(response.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
      expect(response.body).not.toHaveProperty('pending');
    }
    expect((await parts(owner, expired, [1]).expect(410)).body).toMatchObject({
      error: 'UPLOAD_EXPIRED',
    });
    await parts(owner, draft, [2]).expect(400);
    await parts(owner, draft, [1, 1]).expect(400);

    const { pending } = await inventory(owner, draft, [1]);
    const foreignUpload = await sessions.findOneByOrFail({
      id: foreign.uploadId,
    });
    const wrongPart = new URL(pending[0].putUrl);
    wrongPart.searchParams.set('partNumber', '2');
    const wrongKey = new URL(pending[0].putUrl);
    wrongKey.pathname = `/${fixture.storage.bucket}/${foreignUpload.original_key}`;
    const wrongSession = new URL(pending[0].putUrl);
    if (!foreignUpload.multipart_id)
      throw new Error('Missing foreign multipart ID');
    wrongSession.searchParams.set('uploadId', foreignUpload.multipart_id);
    for (const url of [wrongPart, wrongKey, wrongSession]) {
      const denied = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(SMALL_PART),
      });
      expect(denied.ok).toBe(false);
      expect(await denied.text()).toMatch(/SignatureDoesNotMatch/);
    }
    expect((await recordedParts(foreign)).Parts ?? []).toEqual([]);
    expect((await recordedParts(draft)).Parts ?? []).toEqual([]);
    await put(pending[0].putUrl, SMALL_PART);
    expect(
      (await recordedParts(draft)).Parts?.map(({ PartNumber }) => PartNumber),
    ).toEqual([1]);

    await sessions.update(draft.uploadId, { phase: 'finalizing' });
    const blocked = await parts(owner, draft, [1]).expect(409);
    expect(blocked.body).toMatchObject({ error: 'UPLOAD_FINALIZING' });
    expect(blocked.body).not.toHaveProperty('pending');
  });
});
