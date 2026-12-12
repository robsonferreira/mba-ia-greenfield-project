import { ApiProperty } from '@nestjs/swagger';

export class VideoDraftDto {
  @ApiProperty({ example: '1a2B3c4D5e6F' })
  code: string;

  @ApiProperty({ example: '/videos/1a2B3c4D5e6F' })
  videoUrl: string;

  @ApiProperty({ enum: ['draft'] })
  state: 'draft';

  @ApiProperty({
    type: String,
    format: 'uuid',
    description: 'Upload session ID',
  })
  uploadId: string;

  @ApiProperty({ example: 16777216 })
  partSizeBytes: number;

  @ApiProperty({ type: String, format: 'date-time' })
  sessionExpiresAt: string;
}
