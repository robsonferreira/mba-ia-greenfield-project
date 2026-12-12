import { spawn } from 'node:child_process';
import { Injectable } from '@nestjs/common';
import { open } from 'node:fs/promises';
import { type MediaProbe, MediaProcessingError } from './media-policy';

const LOCAL_INPUT = [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'mov',
  '-enable_drefs',
  '0',
];
const FFMPEG = ['-v', 'error', '-nostdin', '-xerror', '-filter_threads', '1'];
const REMUX_TIMEOUT_MS = 30 * 60_000;
const ANALYSIS_TIMEOUT_MS = 60_000;
const MAX_CAPTURE_BYTES = 1024 * 1024;

export class MediaToolExit extends Error {
  constructor(readonly details: string) {
    super('O programa de mídia retornou erro.');
  }
}

@Injectable()
export class MediaTools {
  async probe(path: string, signal: AbortSignal): Promise<MediaProbe> {
    const output = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        ...LOCAL_INPUT,
        '-max_alloc',
        '67108864',
        '-show_entries',
        'format=format_name,duration:format_tags=major_brand,compatible_brands:stream=index,codec_type,codec_name,width,height:stream_disposition=attached_pic',
        '-of',
        'json',
        path,
      ],
      ANALYSIS_TIMEOUT_MS,
      signal,
    );
    return JSON.parse(output.toString('utf8')) as MediaProbe;
  }

  async frame(
    path: string,
    videoIndex: number,
    seconds: number,
    signal: AbortSignal,
  ): Promise<Buffer> {
    return await this.run(
      'ffmpeg',
      [
        ...FFMPEG,
        ...LOCAL_INPUT,
        '-max_alloc',
        '67108864',
        '-threads',
        '2',
        '-ss',
        String(seconds),
        '-i',
        path,
        '-map',
        `0:${videoIndex}`,
        '-frames:v',
        '1',
        '-vf',
        'scale=640:640:force_original_aspect_ratio=decrease',
        '-c:v',
        'mjpeg',
        '-threads',
        '1',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      ANALYSIS_TIMEOUT_MS,
      signal,
    );
  }

  async remux(
    original: string,
    destination: string,
    trackIndexes: number[],
    signal: AbortSignal,
  ): Promise<void> {
    await this.run(
      'ffmpeg',
      [
        ...FFMPEG,
        ...LOCAL_INPUT,
        '-max_alloc',
        '67108864',
        '-i',
        original,
        ...trackIndexes.flatMap((index) => ['-map', `0:${index}`]),
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        destination,
      ],
      REMUX_TIMEOUT_MS,
      signal,
    );
  }

  private async run(
    binary: 'ffmpeg' | 'ffprobe',
    args: string[],
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<Buffer> {
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const output: Buffer[] = [];
      const diagnostics: Buffer[] = [];
      let outputBytes = 0;
      let diagnosticBytes = 0;
      let failure: Error | undefined;
      const stop = (error: Error): void => {
        failure ??= error;
        child.kill('SIGKILL');
      };
      const abort = (): void => stop(new Error('Processamento interrompido.'));
      const timer = setTimeout(
        () => stop(new Error(`Tempo limite de ${binary}.`)),
        timeoutMs,
      );
      signal.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes <= MAX_CAPTURE_BYTES) output.push(chunk);
        else stop(new Error(`Saída de ${binary} excedeu o limite.`));
      });
      child.stderr.on('data', (chunk: Buffer) => {
        diagnosticBytes += chunk.length;
        if (diagnosticBytes <= MAX_CAPTURE_BYTES) diagnostics.push(chunk);
      });
      child.on('error', (error) => {
        failure ??= error;
      });
      child.once('close', (code, exitSignal) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (failure) reject(failure);
        else if (exitSignal)
          reject(new Error(`${binary} encerrou com ${exitSignal}.`));
        else if (code !== 0)
          reject(
            new MediaToolExit(Buffer.concat(diagnostics).toString('utf8')),
          );
        else resolve(Buffer.concat(output));
      });
    });
  }
}

// The index and media may be separated by gigabytes. Only box headers are read.
export async function hasFrontIndex(
  path: string,
  totalBytes: number,
): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(16);
    for (
      let offset = 0, boxes = 0;
      offset + 8 <= totalBytes && boxes < 65_536;
      boxes++
    ) {
      const { bytesRead } = await file.read(header, 0, 16, offset);
      let size = header.readUInt32BE(0);
      const kind = header.toString('ascii', 4, 8);
      const headerSize = size === 1 ? 16 : 8;
      if (size === 0) size = totalBytes - offset;
      else if (size === 1 && bytesRead >= 16)
        size = Number(header.readBigUInt64BE(8));
      if (
        bytesRead < headerSize ||
        size < headerSize ||
        size > totalBytes - offset
      )
        break;
      if (kind === 'moov') return true;
      if (kind === 'mdat') return false;
      offset += size;
    }
    throw new MediaProcessingError(
      'CORRUPT_MEDIA',
      'Estrutura MP4 incompleta.',
    );
  } finally {
    await file.close();
  }
}

export function isJpeg(frame: Buffer): boolean {
  return (
    frame.length > 4 &&
    frame.readUInt16BE(0) === 0xffd8 &&
    frame.readUInt16BE(frame.length - 2) === 0xffd9
  );
}
