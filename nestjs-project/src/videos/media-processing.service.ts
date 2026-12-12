import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import videoConfig from '../config/video.config';
import { MediaFiles, sha256File } from './media-files';
import {
  inspectMedia,
  MediaProcessingError,
  type MediaMetadata,
  type PartialPlaybackEvidence,
  PLAYBACK_PREFIX_BYTES,
} from './media-policy';
import {
  hasFrontIndex,
  isJpeg,
  MediaToolExit,
  MediaTools,
} from './media-tools';

import {
  attemptDirectoryPrefix,
  attemptObjectPrefix,
} from './processing-state';

const DISK_HEADROOM = 64 * 1024 * 1024;
const ATTEMPT_TIMEOUT_MS = 60 * 60_000;

interface MediaInput {
  originalKey: string;
  originalBytes: number;
  attemptId: string;
  signal?: AbortSignal;
}

export interface ProcessedMedia {
  metadata: MediaMetadata;
  coverKey: string;
  playbackKey: string;
  originalSha256: string;
  partialPlayback?: PartialPlaybackEvidence;
}

@Injectable()
export class MediaProcessingService {
  // One job per worker. Reserve room for the next operation on its actual volume.
  private active = false;

  constructor(
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
    private readonly files: MediaFiles,
    private readonly tools: MediaTools,
  ) {}

  async process(input: MediaInput): Promise<ProcessedMedia> {
    if (this.active) {
      throw new MediaProcessingError(
        'WORKER_BUSY',
        'O worker já está processando uma tentativa.',
      );
    }
    if (
      !Number.isSafeInteger(input.originalBytes) ||
      input.originalBytes <= 0 ||
      input.originalBytes > this.config.maxBytes ||
      !/^[a-f\d-]{36}$/i.test(input.attemptId)
    ) {
      throw new MediaProcessingError(
        'CORRUPT_MEDIA',
        'Referência ao original inválida.',
      );
    }

    this.active = true;
    const deadline = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    const signal = input.signal
      ? AbortSignal.any([input.signal, deadline])
      : deadline;
    let directory: string | undefined;
    try {
      signal.throwIfAborted();
      await this.requireDisk(input.originalBytes + DISK_HEADROOM);
      directory = await mkdtemp(
        join(
          this.config.workDirectory,
          attemptDirectoryPrefix(input.attemptId),
        ),
      );
      return await this.processFiles(input, directory, signal);
    } catch (error) {
      if (error instanceof MediaProcessingError) throw error;
      if (
        (error as NodeJS.ErrnoException).code === 'ENOSPC' ||
        (error instanceof MediaToolExit &&
          /no space left on device/i.test(error.details))
      ) {
        throw new MediaProcessingError(
          'INSUFFICIENT_DISK',
          'Disco temporário sem espaço.',
          undefined,
          { cause: error },
        );
      }
      throw new MediaProcessingError(
        'MEDIA_RETRY',
        'Não foi possível processar o arquivo nesta tentativa.',
        undefined,
        { cause: error },
      );
    } finally {
      try {
        if (directory) await rm(directory, { recursive: true, force: true });
      } finally {
        this.active = false;
      }
    }
  }

  private async processFiles(
    input: MediaInput,
    directory: string,
    signal: AbortSignal,
  ): Promise<ProcessedMedia> {
    const original = join(directory, 'original.mp4');
    const playback = join(directory, 'playback.mp4');
    const keyPrefix = `${attemptObjectPrefix(input.originalKey, input.attemptId)}${randomUUID()}`;
    const originalSha256 = await this.files.download(
      input.originalKey,
      original,
      input.originalBytes,
      signal,
    );

    const tracks = await this.identify(original, signal);
    const cover = await this.cover(
      original,
      tracks.videoIndex,
      tracks.metadata.durationMs,
      signal,
    );
    let playbackKey = input.originalKey;
    let partialPlayback: PartialPlaybackEvidence | undefined;

    if (!(await hasFrontIndex(original, input.originalBytes))) {
      try {
        await this.requireDisk(input.originalBytes + DISK_HEADROOM);
        await this.tools.remux(
          original,
          playback,
          [tracks.videoIndex, ...tracks.audioIndexes],
          signal,
        );
        const copyBytes = (await stat(playback)).size;
        if (!(await hasFrontIndex(playback, copyBytes)))
          throw new Error('A cópia continua com índice no fim.');
        playbackKey = `${keyPrefix}/playback.mp4`;
      } catch (error) {
        signal.throwIfAborted();
        await rm(playback, { force: true });
        partialPlayback = await this.provePartialPlayback(
          input,
          original,
          directory,
          tracks.videoIndex,
          signal,
        );
        if (partialPlayback.outcome !== 'frame_decoded') {
          throw new MediaProcessingError(
            'PLAYBACK_COPY_REQUIRED',
            'A cópia de reprodução continua necessária.',
            partialPlayback,
            { cause: error },
          );
        }
      }

      if ((await sha256File(original, signal)) !== originalSha256) {
        throw new Error(
          'O conteúdo local do original mudou durante a preparação.',
        );
      }
    }

    if (playbackKey !== input.originalKey) {
      await this.files.uploadPlayback(playbackKey, playback, signal);
    }
    const coverKey = `${keyPrefix}/cover.jpg`;
    await this.files.uploadCover(coverKey, cover, signal);
    return {
      metadata: tracks.metadata,
      coverKey,
      playbackKey,
      originalSha256,
      partialPlayback,
    };
  }

  private async identify(
    original: string,
    signal: AbortSignal,
  ): Promise<ReturnType<typeof inspectMedia>> {
    try {
      return inspectMedia(await this.tools.probe(original, signal));
    } catch (error) {
      if (!(error instanceof MediaToolExit)) throw error;
      if (/format not on whitelist/i.test(error.details)) {
        throw new MediaProcessingError(
          'UNSUPPORTED_MEDIA',
          'Contêiner MP4 obrigatório.',
          undefined,
          { cause: error },
        );
      }
      // A nonzero exit alone does not distinguish malformed content from I/O.
      if (
        !/invalid data|moov atom not found|invalid (?:atom|box)|error reading header|end of file/i.test(
          error.details,
        )
      ) {
        throw error;
      }
      throw new MediaProcessingError(
        'CORRUPT_MEDIA',
        'O original não pôde ser interpretado.',
        undefined,
        { cause: error },
      );
    }
  }

  private async cover(
    original: string,
    videoIndex: number,
    durationMs: number,
    signal: AbortSignal,
  ): Promise<Buffer> {
    try {
      if (durationMs >= 1_000) {
        const middle = await this.tools.frame(
          original,
          videoIndex,
          durationMs / 2_000,
          signal,
        );
        if (isJpeg(middle)) return middle;
      }
      const first = await this.tools.frame(original, videoIndex, 0, signal);
      if (isJpeg(first)) return first;
    } catch (error) {
      if (
        !(error instanceof MediaToolExit) ||
        !/invalid data|error while decoding|invalid nal/i.test(error.details)
      )
        throw error;
      throw new MediaProcessingError(
        'CORRUPT_MEDIA',
        'Nenhum quadro decodificável foi encontrado.',
        undefined,
        { cause: error },
      );
    }
    throw new MediaProcessingError(
      'CORRUPT_MEDIA',
      'Nenhum quadro decodificável foi encontrado.',
    );
  }

  private async provePartialPlayback(
    input: MediaInput,
    original: string,
    directory: string,
    videoIndex: number,
    signal: AbortSignal,
  ): Promise<PartialPlaybackEvidence> {
    const prefixBytes = Math.min(
      PLAYBACK_PREFIX_BYTES,
      input.originalBytes - 1,
    );
    const prefix = join(directory, 'prefix.mp4');
    const evidence: PartialPlaybackEvidence = {
      objectKey: input.originalKey,
      totalBytes: input.originalBytes,
      prefixBytes,
      outcome: 'inconclusive',
    };
    if (prefixBytes <= 0) return evidence;
    await this.requireDisk(prefixBytes);
    // The decoder receives a seekable file ending at the limit. It has no URL
    // or input pointing at the full original and cannot request missing bytes.
    await pipeline(
      createReadStream(original, { start: 0, end: prefixBytes - 1 }),
      createWriteStream(prefix, { flags: 'wx' }),
      { signal },
    );
    try {
      if (isJpeg(await this.tools.frame(prefix, videoIndex, 0, signal))) {
        evidence.outcome = 'frame_decoded';
      }
    } catch (error) {
      if (!(error instanceof MediaToolExit)) throw error;
    }
    return evidence;
  }

  private async requireDisk(bytes: number): Promise<void> {
    const { bavail, bsize } = await statfs(this.config.workDirectory, {
      bigint: true,
    });
    if (bavail * bsize < BigInt(bytes)) {
      throw new MediaProcessingError(
        'INSUFFICIENT_DISK',
        'Disco temporário sem espaço para a tentativa.',
      );
    }
  }
}
