import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  Min,
} from 'class-validator';

const MAX_PARTS_PER_REQUEST = 100;

export class AuthorizeUploadPartsDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'integer', minimum: 1 },
    minItems: 1,
    maxItems: MAX_PARTS_PER_REQUEST,
    uniqueItems: true,
    example: [1, 2, 3],
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_PARTS_PER_REQUEST)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  partNumbers: number[];
}

export class ReceivedUploadPartDto {
  @ApiProperty() number: number;
  @ApiProperty() sizeBytes: number;
  @ApiProperty() etag: string;
}

export class PendingUploadPartDto {
  @ApiProperty() number: number;
  @ApiProperty() putUrl: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}

export class UploadPartsDto {
  @ApiProperty({ type: [ReceivedUploadPartDto] })
  received: ReceivedUploadPartDto[];
  @ApiProperty({ type: [PendingUploadPartDto] })
  pending: PendingUploadPartDto[];
  @ApiProperty({ format: 'date-time' }) sessionExpiresAt: string;
}
