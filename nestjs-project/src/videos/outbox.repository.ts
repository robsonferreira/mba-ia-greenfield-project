import { Injectable } from '@nestjs/common';
import { DataSource, In, IsNull, Raw } from 'typeorm';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VIDEO_PROCESS_EVENT } from './video-processing-message';

const RESERVATION_MS = 30_000;
const RETRY_MS = 2_000;
const RESERVATION_BATCH = 20;

@Injectable()
export class OutboxRepository {
  constructor(private readonly db: DataSource) {}

  async reserve(owner: string): Promise<VideoOutbox[]> {
    return await this.db.transaction(async (manager) => {
      const outbox = manager.getRepository(VideoOutbox);
      const batch = await outbox
        .createQueryBuilder('event')
        .where('event.type = :type AND event.sent_at IS NULL', {
          type: VIDEO_PROCESS_EVENT,
        })
        .andWhere('event.next_delivery_at <= CURRENT_TIMESTAMP')
        .andWhere(
          '(event.reserved_until IS NULL OR event.reserved_until <= CURRENT_TIMESTAMP)',
        )
        .orderBy('event.next_delivery_at', 'ASC')
        .addOrderBy('event.id', 'ASC')
        .take(RESERVATION_BATCH)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      if (batch.length) {
        await outbox.update(
          { id: In(batch.map(({ id }) => id)) },
          {
            reservation_owner: owner,
            reserved_until: () =>
              `CURRENT_TIMESTAMP + INTERVAL '${RESERVATION_MS} milliseconds'`,
          },
        );
      }
      return batch;
    });
  }

  async markSent(id: string, owner: string): Promise<boolean> {
    const result = await this.db.getRepository(VideoOutbox).update(
      {
        id,
        reservation_owner: owner,
        sent_at: IsNull(),
        reserved_until: Raw((column) => `${column} > CURRENT_TIMESTAMP`),
      },
      {
        sent_at: () => 'CURRENT_TIMESTAMP',
        reservation_owner: null,
        reserved_until: null,
      },
    );
    return result.affected === 1;
  }

  async retryLater(id: string, owner: string): Promise<void> {
    await this.db.getRepository(VideoOutbox).update(
      { id, reservation_owner: owner, sent_at: IsNull() },
      {
        next_delivery_at: () =>
          `CURRENT_TIMESTAMP + INTERVAL '${RETRY_MS} milliseconds'`,
        reservation_owner: null,
        reserved_until: null,
      },
    );
  }
}
