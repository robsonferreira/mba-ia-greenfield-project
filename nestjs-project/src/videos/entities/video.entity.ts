import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  ForeignKey,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { VideoUpload } from './video-upload.entity';
import { VideoOutbox } from './video-outbox.entity';
import { VideoProcessingAttempt } from './video-processing-attempt.entity';

export type VideoState = 'draft' | 'processing' | 'ready' | 'error';

@Entity('videos')
@Unique('uq_videos_code', ['code'])
@Unique('uq_videos_id_channel', ['id', 'channel_id'])
@Unique('uq_videos_original_key', ['original_key'])
@Index('idx_videos_channel', ['channel_id'])
@Check('ck_videos_version', '"version" > 0')
@Check(
  'ck_videos_state',
  `"state" IN ('draft', 'processing', 'ready', 'error')`,
)
@Check(
  'ck_videos_original',
  `"state" = 'draft' OR ("original_key" IS NOT NULL AND "original_bytes" IS NOT NULL AND "original_bytes" > 0)`,
)
@Check(
  'ck_videos_ready',
  `"state" <> 'ready' OR ("cover_key" IS NOT NULL AND "playback_key" IS NOT NULL AND "duration_ms" IS NOT NULL AND "duration_ms" > 0 AND "metadata" IS NOT NULL AND "current_attempt_id" IS NOT NULL)`,
)
@Check(
  'ck_videos_error',
  `"state" <> 'error' OR ("error_code" IS NOT NULL AND "error_message" IS NOT NULL)`,
)
@ForeignKey(
  'VideoProcessingAttempt',
  ['current_attempt_id', 'id', 'version'],
  ['id', 'video_id', 'version'],
  { name: 'fk_videos_current_attempt' },
)
export class Video {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  channel_id: string;

  @Column({ type: 'varchar' })
  code: string;

  @Column({ type: 'varchar' })
  title: string;

  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ type: 'varchar', default: 'draft' })
  state: VideoState;

  @Column({ type: 'text', nullable: true })
  original_key: string | null;

  @Column({ type: 'bigint', nullable: true })
  original_bytes: string | null;

  @Column({ type: 'text', nullable: true })
  cover_key: string | null;

  @Column({ type: 'text', nullable: true })
  playback_key: string | null;

  @Column({ type: 'bigint', nullable: true })
  duration_ms: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  error_code: string | null;

  @Column({ type: 'text', nullable: true })
  error_message: string | null;

  @Column({ type: 'uuid', nullable: true })
  current_attempt_id: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Channel, { nullable: false })
  @JoinColumn({ name: 'channel_id' })
  channel: Relation<Channel>;

  @OneToMany(() => VideoUpload, (upload) => upload.video)
  uploads: Relation<VideoUpload[]>;

  @OneToMany(() => VideoOutbox, (event) => event.video)
  outbox: Relation<VideoOutbox[]>;

  @OneToMany(() => VideoProcessingAttempt, (attempt) => attempt.video)
  attempts: Relation<VideoProcessingAttempt[]>;
}
