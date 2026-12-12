import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { VideoState } from '../entities/video.entity';

export class CompletionPartDto {
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 10000 })
  @IsInt()
  @Min(1)
  @Max(10_000)
  number: number;

  @ApiProperty({
    description: 'ETag returned by the multipart PUT',
    example: '"b1946ac92492d2347c6235b4d2611184"',
  })
  @IsString()
  @Matches(/^\S{1,128}$/u)
  etag: string;
}

export class CompleteUploadDto {
  @ApiProperty({
    type: [CompletionPartDto],
    maxItems: 10000,
    description: 'Complete manifest, ordered by part number without duplicates',
  })
  @IsArray()
  @ArrayMaxSize(10_000)
  @ValidateNested({ each: true })
  @Type(() => CompletionPartDto)
  parts: CompletionPartDto[];
}

export class CompletedUploadDto {
  @ApiProperty({ example: '1a2B3c4D5e6F' })
  code: string;

  @ApiProperty({
    enum: ['draft', 'processing', 'ready', 'error'],
    example: 'processing',
  })
  state: VideoState;

  @ApiProperty({ example: '/videos/1a2B3c4D5e6F' })
  videoUrl: string;
}
