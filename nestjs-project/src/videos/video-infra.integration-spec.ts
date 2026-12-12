import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import {
  BullModule,
  getQueueToken,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue, QueueEvents, type Job } from 'bullmq';
import { randomUUID } from 'node:crypto';
import videoConfig from '../config/video.config';
import { VideoInfraModule } from './video-infra.module';
import { VideoStorage } from './video-storage';

const testNamespace = `video-infra-test-${randomUUID()}`;
const corsOrigin = process.env.VIDEO_CORS_ORIGIN ?? 'http://localhost:3001';

@Processor(testNamespace)
class ProbeConsumer extends WorkerHost {
  async process(job: Job<{ marker: string }>): Promise<string> {
    return await Promise.resolve(job.data.marker);
  }
}

describe('Video infrastructure with Redis and MinIO', () => {
  let module: TestingModule;
  let storage: VideoStorage;

  beforeAll(async () => {
    const composeConfig = videoConfig();
    const config: ConfigType<typeof videoConfig> = {
      ...composeConfig,
      storage: {
        ...composeConfig.storage,
        bucket: testNamespace,
        // Use the container DNS for this in-Compose transport check.
        publicEndpoint: composeConfig.storage.endpoint,
      },
    };
    module = await Test.createTestingModule({
      imports: [
        VideoInfraModule,
        BullModule.registerQueue({ name: testNamespace }),
      ],
      providers: [ProbeConsumer],
    })
      .overrideProvider(videoConfig.KEY)
      .useValue(config)
      .compile();
    storage = module.get(VideoStorage);
    await storage.ensureBucket();
    await module.init();
  });

  afterAll(async () => {
    if (!module) return;
    try {
      await storage.client.send(
        new DeleteBucketCommand({ Bucket: storage.bucket }),
      );
    } finally {
      await module.close();
    }
  });

  it('delivers a job through the Nest adapter to a real consumer', async () => {
    const queue = module.get<Queue<{ marker: string }, string>>(
      getQueueToken(testNamespace),
    );
    const events = new QueueEvents(testNamespace, {
      connection: queue.opts.connection,
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add('probe', { marker: testNamespace });
      await expect(job.waitUntilFinished(events, 5000)).resolves.toBe(
        testNamespace,
      );
    } finally {
      await events.close();
      await module.get(ProbeConsumer).worker.close();
      await queue.obliterate();
    }
  });

  it('uploads, lists and completes two signed parts, then reads a range', async () => {
    const { client, bucket: Bucket } = storage;
    const Key = 'multipart.bin';
    const first = Buffer.alloc(5 * 1024 * 1024, 65);
    const last = Buffer.from('tail');
    const { UploadId } = await client.send(
      new CreateMultipartUploadCommand({ Bucket, Key }),
    );
    if (!UploadId) throw new Error('MinIO did not return UploadId');
    let complete = false;

    try {
      const urls = await Promise.all(
        [1, 2].map((part) => storage.signPart(Key, UploadId, part)),
      );
      const preflight = await fetch(urls[0], {
        method: 'OPTIONS',
        headers: {
          Origin: corsOrigin,
          'Access-Control-Request-Method': 'PUT',
          'Access-Control-Request-Headers': 'content-type',
        },
      });
      expect(preflight.ok).toBe(true);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(
        corsOrigin,
      );

      const putPart = async (
        index: number,
        bytes: Buffer,
      ): Promise<string | null> => {
        const response = await fetch(urls[index], {
          method: 'PUT',
          body: new Uint8Array(bytes),
          headers: { Origin: corsOrigin },
        });
        expect(response.status).toBe(200);
        expect(
          response.headers.get('access-control-expose-headers')?.toLowerCase(),
        ).toContain('etag');
        return response.headers.get('etag');
      };
      const firstTag = await putPart(0, first);
      const initial = await client.send(
        new ListPartsCommand({ Bucket, Key, UploadId }),
      );
      expect(initial.Parts).toEqual([
        expect.objectContaining({
          PartNumber: 1,
          Size: first.length,
          ETag: firstTag,
        }),
      ]);

      const lastTag = await putPart(1, last);
      const { Parts } = await client.send(
        new ListPartsCommand({ Bucket, Key, UploadId }),
      );
      expect(Parts).toEqual([
        expect.objectContaining({
          PartNumber: 1,
          Size: first.length,
          ETag: firstTag,
        }),
        expect.objectContaining({
          PartNumber: 2,
          Size: last.length,
          ETag: lastTag,
        }),
      ]);

      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key,
          UploadId,
          MultipartUpload: {
            Parts: Parts?.map(({ PartNumber, ETag }) => ({ PartNumber, ETag })),
          },
        }),
      );
      complete = true;
      const url = await storage.signRead(Key);
      const response = await fetch(url, {
        headers: { Origin: corsOrigin, Range: `bytes=${first.length}-` },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe(
        `bytes ${first.length}-${first.length + last.length - 1}/${first.length + last.length}`,
      );
      expect(
        response.headers.get('access-control-expose-headers')?.toLowerCase(),
      ).toContain('content-range');
      expect(await response.text()).toBe('tail');
      const anonymous = await fetch(new URL(new URL(url).pathname, url));
      expect(anonymous.status).toBe(403);
      await anonymous.text();
    } finally {
      if (complete) {
        await client.send(new DeleteObjectCommand({ Bucket, Key }));
      } else {
        await client.send(
          new AbortMultipartUploadCommand({ Bucket, Key, UploadId }),
        );
      }
    }
  }, 15_000);

  it('preserves the bucket and reads back an image written by the worker client', async () => {
    const { client, bucket: Bucket } = storage;
    const Key = 'cover.png';
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS4cAAAAASUVORK5CYII=',
      'base64',
    );
    try {
      await client.send(
        new PutObjectCommand({
          Bucket,
          Key,
          Body: image,
          ContentType: 'image/png',
        }),
      );
      await storage.ensureBucket();
      const object = await client.send(new GetObjectCommand({ Bucket, Key }));
      expect(object.ContentType).toBe('image/png');
      expect(await object.Body?.transformToByteArray()).toEqual(
        new Uint8Array(image),
      );
    } finally {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    }
  });
});
