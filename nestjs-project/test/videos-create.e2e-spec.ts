import { JwtService } from '@nestjs/jwt';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { VideoUpload } from '../src/videos/entities/video-upload.entity';
import { Video } from '../src/videos/entities/video.entity';
import { VideoCode } from '../src/videos/video-code';
import {
  createStartUploadFixture,
  forcePublicCodeCollision,
} from '../src/test/start-upload-fixture';
import type { VideoDraftDto } from '../src/videos/dto/video-draft.dto';

describe('videos-create', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;

  beforeAll(async () => {
    fixture = await createStartUploadFixture();
  });
  beforeEach(() => {
    fixture.app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await fixture?.close();
  });

  function post(
    user: { id: string; email: string } | undefined,
    key: string,
    body = { title: 'Aula', sizeBytes: 8192 },
  ) {
    const call = request(fixture.app.getHttpServer())
      .post('/videos')
      .set('Idempotency-Key', key);
    if (user) {
      const token = fixture.app
        .get(JwtService)
        .sign({ sub: user.id, email: user.email });
      call.set('Authorization', `Bearer ${token}`);
    }
    return call.send(body);
  }

  it('criar-no-canal-e-repetir-o-pedido', async () => {
    const { user, channel } = await fixture.owner();
    await fixture.owner();
    const key = randomUUID();
    const response = await post(user, key).expect(201);
    const body = response.body as VideoDraftDto;
    expect(body.code).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(body).toMatchObject({
      videoUrl: `/videos/${body.code}`,
      state: 'draft',
      partSizeBytes: 16 * 1024 * 1024,
    });
    expect(Date.parse(body.sessionExpiresAt)).toBeGreaterThan(Date.now());
    const uploads = fixture.db.getRepository(VideoUpload);
    const upload = await uploads.findOneOrFail({
      where: { id: body.uploadId },
      relations: { video: true },
    });
    expect(upload).toMatchObject({
      channel_id: channel.id,
      idempotency_key: key,
      expected_bytes: '8192',
      video: {
        channel_id: channel.id,
        title: 'Aula',
        state: 'draft',
        code: body.code,
      },
    });
    expect(await fixture.multipartIds(upload.original_key)).toEqual([
      upload.multipart_id,
    ]);
    const replay = await post(user, key).expect(200);
    expect(replay.body).toEqual(body);
    for (const payload of [
      { title: 'Mudou', sizeBytes: 8192 },
      { title: 'Aula', sizeBytes: 8193 },
    ]) {
      const conflict = await post(user, key, payload).expect(409);
      expect(conflict.body).toMatchObject({ error: 'IDEMPOTENCY_CONFLICT' });
    }
    expect(await uploads.countBy({ channel_id: channel.id })).toBe(1);
    expect(
      await fixture.db.getRepository(Video).countBy({ channel_id: channel.id }),
    ).toBe(1);
    expect(await uploads.findOneByOrFail({ id: upload.id })).toMatchObject({
      expected_bytes: '8192',
    });
  });

  it('aceitar-o-limite-inclusivo', async () => {
    const { user, channel } = await fixture.owner();
    await post(user, randomUUID(), {
      title: 'Limite',
      sizeBytes: 10_000_000_000,
    }).expect(201);
    const oversized = await post(user, randomUUID(), {
      title: 'Acima',
      sizeBytes: 10_000_000_001,
    }).expect(413);
    expect(oversized.body).toMatchObject({ error: 'VIDEO_TOO_LARGE' });
    expect(
      await fixture.db.getRepository(Video).countBy({ channel_id: channel.id }),
    ).toBe(1);
    expect(
      await fixture.db
        .getRepository(VideoUpload)
        .countBy({ channel_id: channel.id }),
    ).toBe(1);
    const invalid = await post(user, randomUUID(), {
      title: '   ',
      sizeBytes: 1.5,
    }).expect(400);
    expect(invalid.body).toMatchObject({ error: 'VALIDATION_ERROR' });
  });

  it('preservar-os-dois-rascunhos-na-colisao', async () => {
    const owners = await Promise.all([fixture.owner(), fixture.owner()]);
    const collision = forcePublicCodeCollision();
    jest
      .spyOn(fixture.app.get(VideoCode), 'next')
      .mockImplementation(() => collision.next());
    const responses = await Promise.all(
      owners.map(({ user }) => post(user, randomUUID()).expect(201)),
    );
    const drafts = responses.map(({ body }) => body as VideoDraftDto);
    expect(new Set(drafts.map(({ code }) => code))).toEqual(
      new Set([collision.first, collision.second]),
    );
    expect(drafts[0].uploadId).not.toBe(drafts[1].uploadId);
    for (const [index, draft] of drafts.entries()) {
      const upload = await fixture.db.getRepository(VideoUpload).findOneOrFail({
        where: { id: draft.uploadId },
        relations: { video: true },
      });
      expect(upload).toMatchObject({
        channel_id: owners[index].channel.id,
        video: { state: 'draft', code: draft.code },
      });
    }
  });

  it('recusar-inicio-sem-sessao-autenticada', async () => {
    const videos = fixture.db.getRepository(Video);
    const uploads = fixture.db.getRepository(VideoUpload);
    const before = [await videos.count(), await uploads.count()];
    await post(undefined, randomUUID()).expect(401);
    expect([await videos.count(), await uploads.count()]).toEqual(before);
  });

  it('retomar-apos-falha-de-inicializacao-no-storage', async () => {
    const { user, channel } = await fixture.owner();
    const key = randomUUID();
    const middleware = 'minioConnectionInterrupted';
    fixture.storage.client.middlewareStack.add(
      () => () => {
        throw new Error('Simulated MinIO connection loss');
      },
      { name: middleware, step: 'finalizeRequest' },
    );
    try {
      const unavailable = await post(user, key).expect(503);
      expect(unavailable.body).toMatchObject({ error: 'STORAGE_UNAVAILABLE' });
    } finally {
      fixture.storage.client.middlewareStack.remove(middleware);
    }
    const uploads = fixture.db.getRepository(VideoUpload);
    const pending = await uploads.findOneOrFail({
      where: { channel_id: channel.id, idempotency_key: key },
      relations: { video: true },
    });
    expect(pending).toMatchObject({
      multipart_id: null,
      video: { state: 'draft' },
    });
    const replay = await post(user, key).expect(200);
    expect(replay.body).toMatchObject({
      code: pending.video.code,
      uploadId: pending.id,
    });
    const recovered = await uploads.findOneByOrFail({ id: pending.id });
    expect(recovered.multipart_id).toEqual(expect.any(String));
    expect(await fixture.multipartIds(recovered.original_key)).toEqual([
      recovered.multipart_id,
    ]);
    expect(await uploads.countBy({ channel_id: channel.id })).toBe(1);
    expect(
      await fixture.db.getRepository(Video).countBy({ channel_id: channel.id }),
    ).toBe(1);
  });
});
