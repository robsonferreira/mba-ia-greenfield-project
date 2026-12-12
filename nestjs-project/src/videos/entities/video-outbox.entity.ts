import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';
import { Video } from './video.entity';

@Entity('video_outbox')
@Unique('uq_video_outbox_version_type', ['video_id', 'version', 'type'])
@Index('idx_video_outbox_pending', ['next_delivery_at'], {
  where: '"sent_at" IS NULL',
})
@Check('ck_video_outbox_version', '"version" > 0')
export class VideoOutbox {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  video_id: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'varchar' })
  type: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  next_delivery_at: Date;

  @Column({ type: 'uuid', nullable: true })
  reservation_owner: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  reserved_until: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  sent_at: Date | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Video, (video) => video.outbox, { nullable: false })
  @JoinColumn({ name: 'video_id' })
  video: Relation<Video>;
}
