import {
  HeadObjectCommand,
  PutObjectCommand,
  type ListPartsCommandInput,
} from '@aws-sdk/client-s3';
import { createStartUploadFixture } from '../test/start-upload-fixture';
import { stageUpload } from '../test/complete-upload-fixture';
import { CompleteUploadService } from './complete-upload.service';
import { VideoUpload } from './entities/video-upload.entity';
import { setTimeout } from 'node:timers/promises';

describe('Complete upload (PostgreSQL and MinIO)', () => {
  let fixture: Awaited<ReturnType<typeof createStartUploadFixture>>;
  beforeAll(async () => {
    fixture = await createStartUploadFixture();
  });
  afterAll(async () => {
    await fixture?.close();
  });

  it('validates the paginated inventory and accepts only the verified original', async () => {
    const size = 16 * 1024 * 1024;
    const staged = await stageUpload(fixture, size + 1024, [size, 1024]);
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
      { step: 'initialize', name: 'singlePartPage' },
    );
    try {
      const { draft, user, parts } = staged;
      const result = await fixture.app
        .get(CompleteUploadService)
        .complete(user.id, draft.code, draft.uploadId, parts);
      expect(result).toMatchObject({
        accepted: true,
        result: { state: 'processing' },
      });
      expect(markers).toEqual([undefined, '1']);
      const after = await staged.snapshot();
      expect(after).toMatchObject({
        phase: 'accepted',
        objectBytes: size + 1024,
        originalBytes: String(size + 1024),
        originalKey: staged.upload.original_key,
      });
      expect(after.jobs).toHaveLength(1);
      expect(after.jobs[0]).toMatchObject({
        type: 'video.process.v1',
        sent_at: null,
      });
    } finally {
      fixture.storage.client.middlewareStack.remove('singlePartPage');
    }
  });

  it('rejects an incorrect final object size and creates no job', async () => {
    const staged = await stageUpload(fixture, 1024, [1024]);
    // Simulate a stored object of the wrong size at the reserved key.
    await fixture.storage.client.send(
      new PutObjectCommand({
        Bucket: fixture.storage.bucket,
        Key: staged.upload.original_key,
        Body: new Uint8Array(512),
      }),
    );
    await expect(
      fixture.app
        .get(CompleteUploadService)
        .complete(
          staged.user.id,
          staged.draft.code,
          staged.draft.uploadId,
          staged.parts,
        ),
    ).rejects.toMatchObject({ httpStatus: 409, errorCode: 'UPLOAD_MISMATCH' });
    const head = await fixture.storage.client.send(
      new HeadObjectCommand({
        Bucket: fixture.storage.bucket,
        Key: staged.upload.original_key,
      }),
    );
    expect(head.ContentLength).toBe(512);
    expect(await staged.snapshot()).toMatchObject({
      state: 'draft',
      phase: 'rejected',
      originalKey: null,
      jobs: [],
    });
  });

  it('resumes the reserved multipart even after the session expires', async () => {
    const staged = await stageUpload(fixture, 1024, [1024]);
    await fixture.db.getRepository(VideoUpload).update(staged.upload.id, {
      phase: 'finalizing',
      completion_manifest: staged.parts,
      expires_at: new Date(0),
      updated_at: new Date(0),
    });
    expect(
      await fixture.storage.objectSize(staged.upload.original_key),
    ).toBeNull();
    const deadline = Date.now() + 9000;
    let after = await staged.snapshot();
    while (after.state !== 'processing' && Date.now() < deadline) {
      await setTimeout(100);
      after = await staged.snapshot();
    }
    expect(after).toMatchObject({
      state: 'processing',
      objectBytes: 1024,
      phase: 'accepted',
    });
    expect(after.jobs).toHaveLength(1);
  }, 12_000);
});
