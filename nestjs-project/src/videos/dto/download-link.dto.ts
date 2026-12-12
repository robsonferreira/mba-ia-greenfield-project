import { ApiProperty } from '@nestjs/swagger';

export class DownloadLinkDto {
  @ApiProperty({
    format: 'uri',
    description: 'URL temporária para baixar o MP4 original como anexo.',
  })
  url: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: string;
}
