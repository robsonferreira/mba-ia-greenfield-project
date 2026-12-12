import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type FindOptionsSelect } from 'typeorm';
import { DomainException } from '../common/exceptions/domain.exception';
import { Video } from './entities/video.entity';

class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Vídeo não encontrado.');
  }
}

@Injectable()
export class OwnedVideoRepository {
  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
  ) {}

  async find(
    userId: string,
    code: string,
    select: FindOptionsSelect<Video>,
  ): Promise<Video> {
    const video = await this.videos.findOne({
      where: { code, channel: { user_id: userId } },
      select: { ...select, id: true },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }
}
