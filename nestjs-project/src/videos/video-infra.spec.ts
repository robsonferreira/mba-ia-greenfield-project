import { Test } from '@nestjs/testing';
import videoConfig, { videoEnvironmentSchema } from '../config/video.config';
import { VideoInfraModule } from './video-infra.module';
import { VideoStorage } from './video-storage';

const environment = {
  VIDEO_S3_ENDPOINT: 'http://minio:9000',
  VIDEO_S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
  VIDEO_S3_ACCESS_KEY: 'unit-access',
  VIDEO_S3_SECRET_KEY: 'unit-secret',
  VIDEO_S3_BUCKET: 'unit-videos',
  VIDEO_REDIS_HOST: 'redis',
  VIDEO_QUEUE_NAME: 'unit-videos',
  VIDEO_WORK_DIR: '/tmp/videos',
};

describe('Video infrastructure configuration', () => {
  it('rejects an invalid public URL and an undersized multipart part', () => {
    const { error } = videoEnvironmentSchema.validate({
      ...environment,
      VIDEO_S3_PUBLIC_ENDPOINT: 'ftp://minio',
      VIDEO_PART_BYTES: 2,
    });
    expect(error?.details.map(({ path }) => path[0])).toEqual([
      'VIDEO_S3_PUBLIC_ENDPOINT',
      'VIDEO_PART_BYTES',
    ]);
  });

  it('compiles the worker infrastructure and signs the unmodified public endpoint', async () => {
    const config = {
      storage: {
        endpoint: environment.VIDEO_S3_ENDPOINT,
        publicEndpoint: environment.VIDEO_S3_PUBLIC_ENDPOINT,
        credentials: {
          accessKeyId: 'unit-access',
          secretAccessKey: 'unit-secret',
        },
        bucket: 'unit-videos',
      },
      redis: { host: 'redis', port: 6379 },
      linkSeconds: 900,
    };
    const module = await Test.createTestingModule({
      imports: [VideoInfraModule],
    })
      .overrideProvider(videoConfig.KEY)
      .useValue(config)
      .compile();

    try {
      const url = new URL(
        await module.get(VideoStorage).signPart('test.bin', 'upload', 2),
      );
      expect(url.origin).toBe(environment.VIDEO_S3_PUBLIC_ENDPOINT);
      expect(url.pathname).toBe('/unit-videos/test.bin');
      expect(url.searchParams.get('partNumber')).toBe('2');
      expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    } finally {
      await module.close();
    }
  });

  it('defaults to the selected transfer parameters', () => {
    const result = videoEnvironmentSchema.validate(environment);
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({
      VIDEO_MAX_BYTES: 10_000_000_000,
      VIDEO_PART_BYTES: 16 * 1024 * 1024,
      VIDEO_SESSION_SECONDS: 86_400,
      VIDEO_LINK_SECONDS: 900,
    });
  });
});
