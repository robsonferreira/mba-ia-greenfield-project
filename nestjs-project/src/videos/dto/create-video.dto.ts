import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, Matches, Min } from 'class-validator';

export class CreateVideoDto {
  /** Title of the video. */
  @ApiProperty({ example: 'Aula' })
  @IsString()
  @Matches(/\S/u)
  title: string;

  /** Declared size of the original file in bytes. */
  @ApiProperty({ type: 'integer', minimum: 1, example: 8192 })
  @IsInt()
  @Min(1)
  sizeBytes: number;
}
