import { ApiProperty } from '@nestjs/swagger';

export class PlaybackLinkDto {
  @ApiProperty({
    format: 'uri',
    description:
      'URL temporária do objeto de reprodução. Aceita GET com Range.',
  })
  url: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: string;
}
