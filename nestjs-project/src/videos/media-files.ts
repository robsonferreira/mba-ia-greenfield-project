import {
  AbortMultipartUploadCommand,
  GetObjectCommand,
  PutObjectCommand,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VideoStorage } from './video-storage';

const PART_BYTES = 64 * 1024 * 1024;

@Injectable()
export class MediaFiles {
  constructor(private readonly storage: VideoStorage) {}

  async download(
    key: string,
    path: string,
    size: number,
    signal: AbortSignal,
  ): Promise<string> {
    const { client, bucket } = this.storage;
    const { Body, ContentLength } = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { abortSignal: signal },
    );
    if (!(Body instanceof Readable))
      throw new Error('Original sem fluxo de leitura.');
    if (ContentLength !== size) {
      Body.destroy();
      throw new Error('O tamanho do original diverge do tamanho aceito.');
    }

    const hash = createHash('sha256');
    let received = 0;
    const countBytes = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        received += chunk.length;
        if (received > size) {
          next(
            new Error('O armazenamento enviou bytes além do tamanho aceito.'),
          );
          return;
        }
        hash.update(chunk);
        next(null, chunk);
      },
    });
    await pipeline(Body, countBytes, createWriteStream(path, { flags: 'wx' }), {
      signal,
    });
    if (received !== size) throw new Error('Leitura do original interrompida.');
    return hash.digest('hex');
  }

  async uploadCover(
    key: string,
    frame: Buffer,
    signal: AbortSignal,
  ): Promise<void> {
    const { client, bucket } = this.storage;
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: frame,
        ContentType: 'image/jpeg',
      }),
      { abortSignal: signal },
    );
  }

  async uploadPlayback(
    key: string,
    path: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { client, bucket } = this.storage;
    const size = (await stat(path)).size;
    const target = { Bucket: bucket, Key: key };
    if (size <= PART_BYTES) {
      const stream = createReadStream(path);
      try {
        await client.send(
          new PutObjectCommand({
            ...target,
            Body: stream,
            ContentType: 'video/mp4',
            ContentLength: size,
          }),
          { abortSignal: signal },
        );
      } finally {
        stream.destroy();
      }
      return;
    }

    // The key belongs to this invocation, so no other writer can own this upload.
    const uploadId = await this.storage.recoverOrCreateMultipart(
      key,
      'video/mp4',
      signal,
    );
    const parts: { number: number; etag: string }[] = [];
    try {
      for (let start = 0; start < size; start += PART_BYTES) {
        const end = Math.min(start + PART_BYTES, size) - 1;
        const stream = createReadStream(path, { start, end });
        try {
          const number = parts.length + 1;
          const { ETag } = await client.send(
            new UploadPartCommand({
              ...target,
              UploadId: uploadId,
              PartNumber: number,
              ContentLength: end - start + 1,
              Body: stream,
            }),
            { abortSignal: signal },
          );
          if (!ETag) throw new Error('Parte da cópia sem ETag.');
          parts.push({ number, etag: ETag });
        } finally {
          stream.destroy();
        }
      }
      await this.storage.completeMultipart(key, uploadId, parts, signal);
    } catch (error) {
      try {
        await client.send(
          new AbortMultipartUploadCommand({
            ...target,
            UploadId: uploadId,
          }),
          { abortSignal: AbortSignal.timeout(5_000) },
        );
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Não foi possível cancelar a cópia.',
        );
      }
      throw error;
    }
  }
}

export async function sha256File(
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });
  const digest: unknown = hash.read();
  if (!Buffer.isBuffer(digest)) throw new Error('SHA-256 indisponível.');
  return digest.toString('hex');
}
