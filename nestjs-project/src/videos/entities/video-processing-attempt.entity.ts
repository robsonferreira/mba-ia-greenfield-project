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

@Entity('video_processing_attempts')
@Unique('uq_video_attempts_version_id', ['id', 'video_id', 'version'])
@Unique('uq_video_attempts_number', ['video_id', 'version', 'attempt_number'])
@Check('ck_video_attempts_positive', '"version" > 0 AND "attempt_number" > 0')
export class VideoProcessingAttempt {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  video_id: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'int' })
  attempt_number: number;

  @Column({ type: 'timestamptz' })
  lease_expires_at: Date;

  @Column({ type: 'varchar' })
  status: string;

  @Column({ type: 'text' })
  work_directory: string;

  @Column({ type: 'text', nullable: true })
  cover_key: string | null;

  @Column({ type: 'text', nullable: true })
  playback_key: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Video, (video) => video.attempts, { nullable: false })
  @JoinColumn({ name: 'video_id' })
  video: Relation<Video>;
}
