import {
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { Test, type TestingModule } from '@nestjs/testing';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import videoConfig from '../config/video.config';
import { MediaFiles } from './media-files';
import { MediaProcessingService } from './media-processing.service';
import { PLAYBACK_PREFIX_BYTES } from './media-policy';
import { hasFrontIndex, MediaTools } from './media-tools';
import { VideoStorage } from './video-storage';

const exec = promisify(execFile);
const hash = (body: Uint8Array): string =>
  createHash('sha256').update(body).digest('hex');

describe('MediaProcessingService (MinIO and FFmpeg)', () => {
  let module: TestingModule;
  let storage: VideoStorage;
  let service: MediaProcessingService;
  let tools: MediaTools;
  let files: MediaFiles;
  let directory: string;
  let workDirectory: string;
  let original: Buffer;
  let frontIndex: Buffer;
  let bucketCreated = false;

  beforeAll(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), 'streamtube-media-test-'));
    workDirectory = join(directory, 'work');
    await fs.mkdir(workDirectory);
    const config = videoConfig();
    module = await Test.createTestingModule({
      providers: [
        {
          provide: videoConfig.KEY,
          useValue: {
            ...config,
            workDirectory,
            storage: {
              ...config.storage,
              bucket: `media-test-${randomUUID()}`,
            },
          },
        },
        VideoStorage,
        MediaFiles,
        MediaTools,
        MediaProcessingService,
      ],
    }).compile();
    storage = module.get(VideoStorage);
    service = module.get(MediaProcessingService);
    tools = module.get(MediaTools);
    files = module.get(MediaFiles);
    await storage.ensureBucket();
    bucketCreated = true;
    const sample = join(directory, 'sample.mp4');
    const faststart = join(directory, 'faststart.mp4');
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=2:size=160x90:rate=10',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-c:a',
      'aac',
      sample,
    ]);
    await tools.remux(sample, faststart, [0, 1], AbortSignal.timeout(10_000));
    original = await fs.readFile(sample);
    frontIndex = await fs.readFile(faststart);
  }, 30_000);

  afterEach(async () => {
    jest.restoreAllMocks();
    expect(await fs.readdir(workDirectory)).toEqual([]);
  });

  afterAll(async () => {
    try {
      if (bucketCreated) {
        const request = { Bucket: storage.bucket };
        const { Contents } = await storage.client.send(
          new ListObjectsV2Command(request),
        );
        for (const item of Contents ?? []) {
          await storage.client.send(
            new DeleteObjectCommand({ ...request, Key: item.Key }),
          );
        }
        await storage.client.send(new DeleteBucketCommand(request));
      }
    } finally {
      await module?.close();
      if (directory) await fs.rm(directory, { recursive: true, force: true });
    }
  });

  async function upload(body: Buffer): Promise<{
    originalKey: string;
    originalBytes: number;
    attemptId: string;
  }> {
    const originalKey = `originals/${randomUUID()}`;
    await storage.client.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: originalKey,
        Body: body,
      }),
    );
    return { originalKey, originalBytes: body.length, attemptId: randomUUID() };
  }

  async function read(key: string): Promise<Uint8Array> {
    const { Body } = await storage.client.send(
      new GetObjectCommand({ Bucket: storage.bucket, Key: key }),
    );
    if (!Body) throw new Error('Object body missing');
    return await Body.transformToByteArray();
  }

  function freeBox(bytes: number): Buffer {
    const box = Buffer.alloc(bytes);
    box.writeUInt32BE(bytes);
    box.write('free', 4, 'ascii');
    return box;
  }

  it('reads duration, dimensions and codecs, and stores a decodable cover and a front-index copy', async () => {
    const input = await upload(original);
    const before = hash(await read(input.originalKey));

    const result = await service.process(input);

    expect(result.metadata).toEqual({
      format: 'mp4',
      durationMs: 2_000,
      width: 160,
      height: 90,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    expect(result.coverKey).toContain(input.attemptId);
    expect(result.playbackKey).not.toBe(input.originalKey);
    const cover = join(directory, 'cover.jpg');
    await fs.writeFile(cover, await read(result.coverKey));
    await exec('ffmpeg', [
      '-v',
      'error',
      '-xerror',
      '-i',
      cover,
      '-frames:v',
      '1',
      '-f',
      'null',
      '-',
    ]);
    const copy = await read(result.playbackKey);
    const copyPath = join(directory, 'copy.mp4');
    await fs.writeFile(copyPath, copy);
    expect(await hasFrontIndex(copyPath, copy.length)).toBe(true);
    expect(hash(await read(input.originalKey))).toBe(before);
    expect(result.originalSha256).toBe(before);
  });

  it('uses the first frame of a short silent video and preserves a previous cover', async () => {
    const short = join(directory, 'short.mp4');
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=0.1:size=160x90:rate=10',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-movflags',
      '+faststart',
      short,
    ]);
    const input = await upload(await fs.readFile(short));
    const first = await service.process(input);
    const second = await service.process(input);
    expect(second.metadata).toMatchObject({
      durationMs: 100,
      audioCodec: null,
    });
    expect(second.playbackKey).toBe(input.originalKey);
    expect(second.coverKey).not.toBe(first.coverKey);
    expect(hash(await read(second.coverKey))).toBe(
      hash(await read(first.coverKey)),
    );
  });

  it('uses the original after remux failure only after decoding a frame from its prefix', async () => {
    const input = await upload(
      Buffer.concat([original, freeBox(PLAYBACK_PREFIX_BYTES)]),
    );
    const before = hash(await read(input.originalKey));
    const realRemux = tools.remux.bind(tools) as MediaTools['remux'];
    jest
      .spyOn(tools, 'remux')
      .mockImplementationOnce((source, _destination, tracks, signal) =>
        realRemux(
          source,
          join(directory, 'missing-directory', 'copy.mp4'),
          tracks,
          signal,
        ),
      );

    const result = await service.process(input);

    expect(result.playbackKey).toBe(input.originalKey);
    expect(result.partialPlayback).toEqual({
      objectKey: input.originalKey,
      totalBytes: input.originalBytes,
      prefixBytes: PLAYBACK_PREFIX_BYTES,
      outcome: 'frame_decoded',
    });
    expect(hash(await read(input.originalKey))).toBe(before);
    console.info('Prova de prefixo', result.partialPlayback);
  });

  it('requires the copy if the decoder cannot read a frame from the prefix', async () => {
    const moov = original.indexOf('moov') - 4;
    expect(moov).toBeGreaterThan(0);
    const input = await upload(
      Buffer.concat([
        original.subarray(0, moov),
        freeBox(PLAYBACK_PREFIX_BYTES),
        original.subarray(moov),
      ]),
    );
    const before = hash(await read(input.originalKey));
    const realRemux = tools.remux.bind(tools) as MediaTools['remux'];
    jest
      .spyOn(tools, 'remux')
      .mockImplementationOnce((source, _destination, tracks, signal) =>
        realRemux(
          source,
          join(directory, 'missing-directory', 'copy.mp4'),
          tracks,
          signal,
        ),
      );

    const failure: unknown = await service
      .process(input)
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: 'PLAYBACK_COPY_REQUIRED',
      retryable: true,
      evidence: {
        objectKey: input.originalKey,
        totalBytes: input.originalBytes,
        prefixBytes: PLAYBACK_PREFIX_BYTES,
        outcome: 'inconclusive',
      },
    });
    expect(hash(await read(input.originalKey))).toBe(before);
    console.info(
      'Prova de prefixo',
      (failure as { evidence: unknown }).evidence,
    );
  });

  it('distinguishes a corrupt file and a disallowed codec from recoverable failures', async () => {
    const broken = await upload(Buffer.from('broken mp4'));
    const otherCodec = join(directory, 'mpeg4.mp4');
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=1:size=160x90:rate=10',
      '-c:v',
      'mpeg4',
      '-threads',
      '1',
      otherCodec,
    ]);
    const unsupported = await upload(await fs.readFile(otherCodec));

    await expect(service.process(broken)).rejects.toMatchObject({
      code: 'CORRUPT_MEDIA',
      retryable: false,
    });
    await expect(service.process(unsupported)).rejects.toMatchObject({
      code: 'UNSUPPORTED_MEDIA',
      retryable: false,
    });
  });

  it('closes the interrupted MinIO stream and allows another attempt', async () => {
    const input = await upload(frontIndex);
    const abort = new AbortController();
    const handler = storage.client.config.requestHandler as {
      handle(
        request: unknown,
        options?: unknown,
      ): Promise<{ response: { body: unknown } }>;
    };
    const realHandle = handler.handle.bind(handler) as typeof handler.handle;
    let responseStream: Readable | undefined;
    jest
      .spyOn(handler, 'handle')
      .mockImplementationOnce(async (request, options) => {
        const result = await realHandle(request, options);
        const body: unknown = result.response.body;
        if (!(body instanceof Readable))
          throw new Error('Expected Node stream');
        responseStream = body;
        body.once('data', () => abort.abort());
        return result;
      });

    await expect(
      service.process({ ...input, signal: abort.signal }),
    ).rejects.toMatchObject({
      code: 'MEDIA_RETRY',
      retryable: true,
    });
    expect(responseStream?.destroyed).toBe(true);
    expect(await fs.readdir(workDirectory)).toEqual([]);
    await expect(service.process(input)).resolves.toMatchObject({
      playbackKey: input.originalKey,
    });
  });

  it('rejects overlapping work and releases the slot and directory after disk exhaustion', async () => {
    const input = await upload(frontIndex);
    const download = jest
      .spyOn(files, 'download')
      .mockImplementationOnce(async (_key, path) => {
        await fs.writeFile(path, 'partial data');
        throw Object.assign(
          new Error('simulated disk exhaustion after writing'),
          { code: 'ENOSPC' },
        );
      });

    const active = service.process(input);
    await expect(service.process(input)).rejects.toMatchObject({
      code: 'WORKER_BUSY',
      retryable: true,
    });
    await expect(active).rejects.toMatchObject({
      code: 'INSUFFICIENT_DISK',
      retryable: true,
    });
    expect(download).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(workDirectory)).toEqual([]);
    await expect(service.process(input)).resolves.toMatchObject({
      playbackKey: input.originalKey,
    });
  });
});
