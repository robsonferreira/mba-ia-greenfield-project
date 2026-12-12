import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideos1797071108785 implements MigrationInterface {
  name = 'CreateVideos1797071108785';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "video_uploads" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "video_id" uuid NOT NULL, "version" integer NOT NULL, "channel_id" uuid NOT NULL, "idempotency_key" character varying NOT NULL, "request_fingerprint" character varying NOT NULL, "original_key" text NOT NULL, "expected_bytes" bigint NOT NULL, "multipart_id" text, "phase" character varying NOT NULL DEFAULT 'open', "completion_manifest" jsonb, "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uq_video_uploads_original_key" UNIQUE ("original_key"), CONSTRAINT "uq_video_uploads_idempotency" UNIQUE ("channel_id", "idempotency_key"), CONSTRAINT "uq_video_uploads_version" UNIQUE ("video_id", "version"), CONSTRAINT "ck_video_uploads_positive" CHECK ("version" > 0 AND "expected_bytes" > 0), CONSTRAINT "PK_c3def71eaaba3a49539786ef82a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "video_outbox" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "video_id" uuid NOT NULL, "version" integer NOT NULL, "type" character varying NOT NULL, "next_delivery_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "reservation_owner" uuid, "reserved_until" TIMESTAMP WITH TIME ZONE, "sent_at" TIMESTAMP WITH TIME ZONE, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uq_video_outbox_version_type" UNIQUE ("video_id", "version", "type"), CONSTRAINT "ck_video_outbox_version" CHECK ("version" > 0), CONSTRAINT "PK_2fba1b26c33e06c1f663e665782" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_video_outbox_pending" ON "video_outbox" ("next_delivery_at") WHERE "sent_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE "video_processing_attempts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "video_id" uuid NOT NULL, "version" integer NOT NULL, "attempt_number" integer NOT NULL, "lease_expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, "status" character varying NOT NULL, "work_directory" text NOT NULL, "cover_key" text, "playback_key" text, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uq_video_attempts_number" UNIQUE ("video_id", "version", "attempt_number"), CONSTRAINT "uq_video_attempts_version_id" UNIQUE ("id", "video_id", "version"), CONSTRAINT "ck_video_attempts_positive" CHECK ("version" > 0 AND "attempt_number" > 0), CONSTRAINT "PK_608659b74958d0038050dfa14aa" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "channel_id" uuid NOT NULL, "code" character varying NOT NULL, "title" character varying NOT NULL, "version" integer NOT NULL DEFAULT '1', "state" character varying NOT NULL DEFAULT 'draft', "original_key" text, "original_bytes" bigint, "cover_key" text, "playback_key" text, "duration_ms" bigint, "metadata" jsonb, "error_code" text, "error_message" text, "current_attempt_id" uuid, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uq_videos_original_key" UNIQUE ("original_key"), CONSTRAINT "uq_videos_id_channel" UNIQUE ("id", "channel_id"), CONSTRAINT "uq_videos_code" UNIQUE ("code"), CONSTRAINT "ck_videos_error" CHECK ("state" <> 'error' OR ("error_code" IS NOT NULL AND "error_message" IS NOT NULL)), CONSTRAINT "ck_videos_ready" CHECK ("state" <> 'ready' OR ("cover_key" IS NOT NULL AND "playback_key" IS NOT NULL AND "duration_ms" IS NOT NULL AND "duration_ms" > 0 AND "metadata" IS NOT NULL AND "current_attempt_id" IS NOT NULL)), CONSTRAINT "ck_videos_original" CHECK ("state" = 'draft' OR ("original_key" IS NOT NULL AND "original_bytes" IS NOT NULL AND "original_bytes" > 0)), CONSTRAINT "ck_videos_state" CHECK ("state" IN ('draft', 'processing', 'ready', 'error')), CONSTRAINT "ck_videos_version" CHECK ("version" > 0), CONSTRAINT "PK_e4c86c0cf95aff16e9fb8220f6b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_videos_channel" ON "videos" ("channel_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "video_uploads" ADD CONSTRAINT "FK_604a632324eb36427637dffcdea" FOREIGN KEY ("video_id", "channel_id") REFERENCES "videos"("id","channel_id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_outbox" ADD CONSTRAINT "FK_d6292c33c3a7a99c25b01b661ea" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_processing_attempts" ADD CONSTRAINT "FK_fc0c25ca006f8f9df18125cedee" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "fk_videos_current_attempt" FOREIGN KEY ("current_attempt_id", "id", "version") REFERENCES "video_processing_attempts"("id","video_id","version") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "fk_videos_current_attempt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_processing_attempts" DROP CONSTRAINT "FK_fc0c25ca006f8f9df18125cedee"`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_outbox" DROP CONSTRAINT "FK_d6292c33c3a7a99c25b01b661ea"`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_uploads" DROP CONSTRAINT "FK_604a632324eb36427637dffcdea"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_videos_channel"`);
    await queryRunner.query(`DROP TABLE "videos"`);
    await queryRunner.query(`DROP TABLE "video_processing_attempts"`);
    await queryRunner.query(`DROP INDEX "public"."idx_video_outbox_pending"`);
    await queryRunner.query(`DROP TABLE "video_outbox"`);
    await queryRunner.query(`DROP TABLE "video_uploads"`);
  }
}
