import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

class VideoStatusBaseDto {
  @ApiProperty({ example: '1a2B3c4D5e6F' })
  code: string;

  @ApiProperty({ example: 'Introdução' })
  title: string;
}

export class DraftVideoStatusDto extends VideoStatusBaseDto {
  @ApiProperty({ enum: ['draft'], description: 'Upload ainda não aceito.' })
  state: 'draft';
}

export class ProcessingVideoStatusDto extends VideoStatusBaseDto {
  @ApiProperty({
    enum: ['processing'],
    description: 'Upload aceito e processamento pendente ou em execução.',
  })
  state: 'processing';
}

class VideoStatusMetadataDto {
  @ApiPropertyOptional({ example: 'mp4' })
  format?: string;

  @ApiPropertyOptional({ example: 2_000 })
  durationMs?: number;

  @ApiPropertyOptional({ example: 1920 })
  width?: number;

  @ApiPropertyOptional({ example: 1080 })
  height?: number;

  @ApiPropertyOptional({ example: 'h264' })
  videoCodec?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'aac' })
  audioCodec?: string | null;
}

export class ReadyVideoStatusDto extends VideoStatusBaseDto {
  @ApiProperty({ enum: ['ready'], description: 'Processamento concluído.' })
  state: 'ready';

  @ApiProperty({ example: 2_000, description: 'Duração em milissegundos.' })
  durationMs: number;

  @ApiProperty({ type: VideoStatusMetadataDto })
  metadata: VideoStatusMetadataDto;

  @ApiProperty({
    example: '/videos/1a2B3c4D5e6F/playback-links',
    description: 'Caminho da API para pedir ou renovar o acesso à reprodução.',
  })
  playbackLinksPath: string;

  @ApiProperty({
    example: '/videos/1a2B3c4D5e6F/download-links',
    description:
      'Caminho da API para pedir ou renovar o acesso ao download do original.',
  })
  downloadLinksPath: string;
}

class VideoStatusErrorDto {
  @ApiProperty({ example: 'UNSUPPORTED_FORMAT' })
  code: string;

  @ApiProperty({ example: 'Use vídeo H.264 com áudio AAC ou sem áudio.' })
  message: string;
}

export class FailedVideoStatusDto extends VideoStatusBaseDto {
  @ApiProperty({
    enum: ['error'],
    description: 'Falha definitiva ou tentativas esgotadas.',
  })
  state: 'error';

  @ApiProperty({ type: VideoStatusErrorDto })
  error: VideoStatusErrorDto;
}

export type VideoStatusDto =
  | DraftVideoStatusDto
  | ProcessingVideoStatusDto
  | ReadyVideoStatusDto
  | FailedVideoStatusDto;
