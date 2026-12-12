import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';
import { Video } from './video.entity';

export interface UploadPart {
  number: number;
  etag: string;
}

@Entity('video_uploads')
@Unique('uq_video_uploads_version', ['video_id', 'version'])
@Unique('uq_video_uploads_idempotency', ['channel_id', 'idempotency_key'])
@Unique('uq_video_uploads_original_key', ['original_key'])
@Check('ck_video_uploads_positive', '"version" > 0 AND "expected_bytes" > 0')
export class VideoUpload {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  video_id: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'uuid' })
  channel_id: string;

  @Column({ type: 'varchar' })
  idempotency_key: string;

  @Column({ type: 'varchar' })
  request_fingerprint: string;

  @Column({ type: 'text' })
  original_key: string;

  @Column({ type: 'bigint' })
  expected_bytes: string;

  @Column({ type: 'text', nullable: true })
  multipart_id: string | null;

  @Column({ type: 'varchar', default: 'open' })
  phase: string;

  @Column({ type: 'jsonb', nullable: true })
  completion_manifest: UploadPart[] | null;

  @Column({ type: 'timestamptz' })
  expires_at: Date;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Video, (video) => video.uploads, { nullable: false })
  @JoinColumn([
    { name: 'video_id', referencedColumnName: 'id' },
    { name: 'channel_id', referencedColumnName: 'channel_id' },
  ])
  video: Relation<Video>;
}
