export interface MediaMetadata {
  format: 'mp4';
  durationMs: number;
  width: number;
  height: number;
  videoCodec: 'h264';
  audioCodec: 'aac' | null;
}

interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
}

export interface MediaProbe {
  format?: {
    duration?: string;
    format_name?: string;
    tags?: { major_brand?: string; compatible_brands?: string };
  };
  streams?: ProbeStream[];
}

export interface PartialPlaybackEvidence {
  objectKey: string;
  totalBytes: number;
  prefixBytes: number;
  outcome: 'frame_decoded' | 'inconclusive';
}

export const PLAYBACK_PREFIX_BYTES = 8 * 1024 * 1024;

export class MediaProcessingError extends Error {
  constructor(
    readonly code:
      | 'CORRUPT_MEDIA'
      | 'UNSUPPORTED_MEDIA'
      | 'INSUFFICIENT_DISK'
      | 'WORKER_BUSY'
      | 'MEDIA_RETRY'
      | 'PLAYBACK_COPY_REQUIRED',
    message: string,
    readonly evidence?: PartialPlaybackEvidence,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'MediaProcessingError';
  }

  get retryable(): boolean {
    return this.code !== 'CORRUPT_MEDIA' && this.code !== 'UNSUPPORTED_MEDIA';
  }
}

export function inspectMedia(probe: MediaProbe): {
  metadata: MediaMetadata;
  videoIndex: number;
  audioIndexes: number[];
} {
  const { format } = probe;
  const majorBrand = format?.tags?.major_brand;
  const compatibleBrands =
    format?.tags?.compatible_brands?.match(/.{4}/g) ?? [];
  const mp4Brand = /^(?:isom|iso[2-9]|mp4[12]|avc1|dash|M4V |MSNV)$/;
  if (
    !format?.format_name?.split(',').includes('mp4') ||
    !majorBrand ||
    majorBrand === 'qt  ' ||
    ![majorBrand, ...compatibleBrands].some((brand) => mp4Brand.test(brand))
  ) {
    throw new MediaProcessingError(
      'UNSUPPORTED_MEDIA',
      'Contêiner MP4 obrigatório.',
    );
  }

  const videos = probe.streams?.filter(
    (stream) =>
      stream.codec_type === 'video' && !stream.disposition?.attached_pic,
  );
  const video = videos?.[0];
  const audio =
    probe.streams?.filter((stream) => stream.codec_type === 'audio') ?? [];
  if (
    !video ||
    videos?.some((stream) => stream.codec_name !== 'h264') ||
    audio.some((stream) => stream.codec_name !== 'aac')
  ) {
    throw new MediaProcessingError(
      'UNSUPPORTED_MEDIA',
      'Use vídeo H.264 com áudio AAC ou sem áudio.',
    );
  }

  const durationMs = Math.round(Number(format.duration) * 1000);
  const { index, width, height } = video;
  const audioIndexes = audio.flatMap((stream) => stream.index ?? []);
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs <= 0 ||
    index === undefined ||
    !width ||
    !height ||
    audioIndexes.length !== audio.length
  ) {
    throw new MediaProcessingError(
      'CORRUPT_MEDIA',
      'Metadados de vídeo incompletos.',
    );
  }

  return {
    metadata: {
      format: 'mp4',
      durationMs,
      width,
      height,
      videoCodec: 'h264',
      audioCodec: audio.length ? 'aac' : null,
    },
    videoIndex: index,
    audioIndexes,
  };
}
