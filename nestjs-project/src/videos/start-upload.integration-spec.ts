import { CreateMultipartUploadCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import {
  createStartUploadFixture,
  forcePublicCodeCollision,
} from '../test/start-upload-fixture';
import { VideoUpload } from './entities/video-upload.entity';
import { StartUploadService } from './start-upload.service';
import { VideoCode } from './video-code';

describe('StartUploadService (PostgreSQL and MinIO)', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;

  beforeAll(async () => {
    fixture = await createStartUploadFixture();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await fixture?.close();
  });

  const input = { title: 'Aula', sizeBytes: 8192 };

  it('retries the losing transaction after PostgreSQL rejects a concurrent code collision', async () => {
    const owners = await Promise.all([fixture.owner(), fixture.owner()]);
    const collision = forcePublicCodeCollision();
    jest
      .spyOn(fixture.app.get(VideoCode), 'next')
      .mockImplementation(() => collision.next());
    const service = fixture.app.get(StartUploadService);
    const results = await Promise.all(
      owners.map(({ user }) => service.start(user.id, randomUUID(), input)),
    );
    expect(results.every(({ created }) => created)).toBe(true);
    expect(new Set(results.map(({ draft }) => draft.code))).toEqual(
      new Set([collision.first, collision.second]),
    );
    for (const [index, { draft }] of results.entries()) {
      const session = await fixture.db
        .getRepository(VideoUpload)
        .findOneOrFail({
          where: { id: draft.uploadId },
          relations: { video: true },
        });
      expect(session.video).toMatchObject({
        channel_id: owners[index].channel.id,
        code: draft.code,
      });
    }
  });

  it('recovers an upload created before interruption, removes unassociated duplicates, and preserves an active session', async () => {
    const { user, channel } = await fixture.owner();
    const service = fixture.app.get(StartUploadService);
    const active = await service.start(user.id, randomUUID(), input);
    const sessions = fixture.db.getRepository(VideoUpload);
    const activeUpload = await sessions.findOneByOrFail({
      id: active.draft.uploadId,
    });
    const key = randomUUID();
    const interruption = jest
      .spyOn(fixture.storage, 'recoverOrCreateMultipart')
      .mockImplementationOnce(async (originalKey) => {
        // Read through another database connection, proving draft and session are committed.
        const session = await sessions.findOneOrFail({
          where: { original_key: originalKey },
          relations: { video: true },
        });
        expect(session.video).toMatchObject({
          state: 'draft',
          channel_id: channel.id,
        });
        const created = await fixture.storage.client.send(
          new CreateMultipartUploadCommand({
            Bucket: fixture.storage.bucket,
            Key: originalKey,
          }),
        );
        expect(created.UploadId).toBeDefined();
        throw new Error(
          'Simulated interruption before persisting the multipart ID',
        );
      });
    await expect(service.start(user.id, key, input)).rejects.toMatchObject({
      errorCode: 'STORAGE_UNAVAILABLE',
    });
    interruption.mockRestore();

    const pending = await sessions.findOneOrFail({
      where: { channel_id: channel.id, idempotency_key: key },
      relations: { video: true },
    });
    expect(pending.multipart_id).toBeNull();
    const [orphan] = await fixture.multipartIds(pending.original_key);
    expect(orphan).toEqual(expect.any(String));
    const extra = await fixture.storage.client.send(
      new CreateMultipartUploadCommand({
        Bucket: fixture.storage.bucket,
        Key: pending.original_key,
      }),
    );

    const result = await service.start(user.id, key, input);
    expect(result).toMatchObject({
      created: false,
      draft: { code: pending.video.code, uploadId: pending.id },
    });
    const recovered = await sessions.findOneByOrFail({ id: pending.id });
    expect([orphan, extra.UploadId]).toContain(recovered.multipart_id);
    expect(await fixture.multipartIds(recovered.original_key)).toEqual([
      recovered.multipart_id,
    ]);
    expect(await fixture.multipartIds(activeUpload.original_key)).toEqual([
      activeUpload.multipart_id,
    ]);

    await service.start(user.id, key, input);
    expect(await fixture.multipartIds(recovered.original_key)).toEqual([
      recovered.multipart_id,
    ]);
  });
});
