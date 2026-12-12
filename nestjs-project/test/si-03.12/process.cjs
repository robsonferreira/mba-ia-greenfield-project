const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { VideoCode } = require('../../src/videos/video-code');
const { Video } = require('../../src/videos/entities/video.entity');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { JwtService } = require('@nestjs/jwt');
const { DataSource } = require('typeorm');
const { Queue } = require('bullmq');
const { createHash } = require('node:crypto');
const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const videoConfig = require('../../src/config/video.config').default;
const { AppModule } = require('../../src/app.module');
const { DomainExceptionFilter } = require('../../src/common/filters/domain-exception.filter');
const { ValidationExceptionFilter } = require('../../src/common/filters/validation-exception.filter');
const { assertDisposableDatabase } = require('../../src/test/guarded-test-migrations');
const { createControlChannel } = require('../../src/test/video-test-database');
const { User } = require('../../src/users/entities/user.entity');
const { VideoWorkerModule } = require('../../src/videos/video-worker.module');
const { VideoProcessor } = require('../../src/videos/video-processor');
const { VideoMaintenanceService } = require('../../src/videos/video-maintenance.service');
const { MediaFiles } = require('../../src/videos/media-files');
const { MediaTools } = require('../../src/videos/media-tools');
const { VideoStorage } = require('../../src/videos/video-storage');
const { PROCESSING_POLICY } = require('../../src/videos/processing-state');

async function main() {
  const [mode, argument] = process.argv.slice(2);
  const config = videoConfig();
  if (
    process.env.DB_HOST !== 'db' ||
    process.env.DB_NAME !== 'streamtube_setup_test' ||
    !config.queueName.startsWith('si312-') ||
    !config.storage.bucket.startsWith('si312-')
  ) throw new Error('Use the SI-03.12 isolated Compose project');

  const worker = mode === 'worker';
  const app = worker
    ? await NestFactory.createApplicationContext(
        VideoWorkerModule.register(config.queueName, {
          ...PROCESSING_POLICY, leaseMs: 6_000, heartbeatMs: 1_000,
          lockMs: 5_000, stalledMs: 1_000, maintenanceMs: 400, retryMs: 1_500,
        }),
        { logger: ['log', 'warn', 'error'] },
      )
    : await NestFactory.create(AppModule, { logger: mode === 'api' ? ['log', 'warn', 'error'] : false });
  try {
    const db = app.get(DataSource);
    const runner = db.createQueryRunner();
    try {
      await assertDisposableDatabase(runner);
    } finally {
      await runner.release();
    }

    if (mode === 'api') {
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      app.useGlobalFilters(new DomainExceptionFilter(), new ValidationExceptionFilter());
      await app.get(VideoStorage).ensureBucket();
      await app.listen(3000, '0.0.0.0');
      console.log(JSON.stringify({ service: 'api', database: 'streamtube_setup_test' }));
      return;
    }
    if (worker) {
      const processor = app.get(VideoProcessor);
      const maintenance = app.get(VideoMaintenanceService);
      const fault = process.env.SI312_WORKER_MODE;
      if (fault === 'after-cover') {
        const files = app.get(MediaFiles);
        const upload = files.uploadCover.bind(files);
        files.uploadCover = async (key, buffer, signal) => {
          await upload(key, buffer, signal);
          await writeFile(join(config.workDirectory, 'cover-checkpoint.json'), JSON.stringify({
            key, sha256: createHash('sha256').update(buffer).digest('hex'),
          }));
          await new Promise(() => {});
        };
      }
      if (fault === 'remux-failure') {
        const tools = app.get(MediaTools);
        const remux = tools.remux.bind(tools);
        tools.remux = async (source, target, tracks, signal) => {
          try {
            await remux(source, join(target, 'unwritable.mp4'), tracks, signal);
          } catch (error) {
            console.log(JSON.stringify({ injected: 'remux-failure' }));
            throw error;
          }
        };
      }
      await processor.worker.waitUntilReady();
      console.log(JSON.stringify({ service: 'worker', database: 'streamtube_setup_test', fault }));
      maintenance.start();
      await processor.worker.run();
      return;
    }
    if (mode === 'owner') {
      const channel = await createControlChannel(db.manager);
      const user = await db.getRepository(User).findOneByOrFail({ id: channel.user_id });
      const token = app.get(JwtService).sign({ sub: user.id, email: user.email }, { expiresIn: '6h' });
      console.log(JSON.stringify({ channel: channel.id, token }));
    } else if (mode === 'collision') {
      const owners = await Promise.all([createControlChannel(db.manager), createControlChannel(db.manager)]);
      const codes = app.get(VideoCode);
      const next = codes.next.bind(codes);
      const first = next();
      let draws = 0;
      codes.next = () => ++draws <= 2 ? first : next();
      await app.init();
      const drafts = await Promise.all(owners.map(async (owner) => {
        const user = await db.getRepository(User).findOneByOrFail({ id: owner.user_id });
        const token = app.get(JwtService).sign({ sub: user.id, email: user.email });
        const result = await request(app.getHttpServer())
          .post('/videos').auth(token, { type: 'bearer' })
          .set('Idempotency-Key', randomUUID())
          .send({ title: 'SI312 collision', sizeBytes: 10000 });
        if (result.status !== 201) throw new Error('Expected both drafts to be created');
        const video = await db.getRepository(Video).findOneByOrFail({ code: result.body.code });
        if (video.channel_id !== owner.id) throw new Error('Draft channel mismatch');
        return { code: video.code, channel: owner.id, video: video.id, uploadId: result.body.uploadId, path: result.body.videoUrl };
      }));
      if (draws !== 3 || drafts[0].code === drafts[1].code) throw new Error('Collision retry not exercised');
      console.log(JSON.stringify({ firstCode: first, draws, drafts }));
    } else if (mode === 'job' || mode === 'replay') {
      const queue = new Queue(config.queueName, { connection: config.redis });
      try {
        const job = await queue.getJob(argument);
        if (mode === 'replay') await job.retry('completed');
        console.log(JSON.stringify({ id: job?.id, state: await job?.getState(), attemptsStarted: job?.attemptsStarted }));
      } finally {
        await queue.close();
      }
    } else if (mode === 'head') {
      console.log(JSON.stringify({ key: argument, bytes: await app.get(VideoStorage).objectSize(argument) }));
    } else if (mode === 'object') {
      const storage = app.get(VideoStorage);
      const { GetObjectCommand } = require('@aws-sdk/client-s3');
      const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: argument }));
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of object.Body) {
        hash.update(chunk);
        size += chunk.byteLength;
      }
      console.log(JSON.stringify({ key: argument, size, sha256: hash.digest('hex') }));
    } else {
      throw new Error('Unknown harness command');
    }
  } finally {
    if (mode !== 'api' && !worker) await app.close();
  }
}

main().catch((error) => {
  console.error(error.name, error.code ?? '', 'SI-03.12 process failed');
  process.exit(1);
});
