import { UploadPartCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { VideoUpload } from '../videos/entities/video-upload.entity';
import { VideoOutbox } from '../videos/entities/video-outbox.entity';
import { StartUploadService } from '../videos/start-upload.service';
import { createStartUploadFixture } from './start-upload-fixture';

export type UploadFixture = Awaited<
  ReturnType<typeof createStartUploadFixture>
>;

export async function stageUpload(
  fixture: UploadFixture,
  declaredBytes: number,
  sizes: number[],
) {
  const { user } = await fixture.owner();
  const { draft } = await fixture.app
    .get(StartUploadService)
    .start(user.id, randomUUID(), {
      title: 'Original',
      sizeBytes: declaredBytes,
    });
  const uploads = fixture.db.getRepository(VideoUpload);
  const upload = await uploads.findOneByOrFail({ id: draft.uploadId });
  if (!upload.multipart_id) throw new Error('Missing multipart ID');
  const parts = await Promise.all(
    sizes.map(async (size, index) => {
      const number = index + 1;
      const response = await fixture.storage.client.send(
        new UploadPartCommand({
          Bucket: fixture.storage.bucket,
          Key: upload.original_key,
          UploadId: upload.multipart_id ?? undefined,
          PartNumber: number,
          Body: new Uint8Array(size).fill(number),
        }),
      );
      if (!response.ETag) throw new Error('Missing ETag');
      return { number, etag: response.ETag };
    }),
  );
  return {
    user,
    draft,
    upload,
    parts,
    async snapshot() {
      const session = await uploads.findOneOrFail({
        where: { id: upload.id },
        relations: { video: true },
      });
      const jobs = await fixture.db
        .getRepository(VideoOutbox)
        .findBy({ video_id: upload.video_id, version: upload.version });
      return {
        state: session.video.state,
        phase: session.phase,
        manifest: session.completion_manifest,
        originalBytes: session.video.original_bytes,
        originalKey: session.video.original_key,
        objectBytes: await fixture.storage.objectSize(upload.original_key),
        jobs,
      };
    },
  };
}
