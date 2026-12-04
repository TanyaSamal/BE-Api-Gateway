import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitSchema1796412932904 implements MigrationInterface {
  name = 'InitSchema1796412932904';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "outbox_events" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "event_name" character varying(100) NOT NULL, "payload" jsonb NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'PENDING', "created_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_6689a16c00d09b8089f6237f1d2" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_733fafe6b0ec20ec7c93fdbbca" ON "outbox_events"  ("status") `,
    );
    await queryRunner.query(
      `CREATE TABLE "tasks" ("id" uuid NOT NULL, "title" character varying(255) NOT NULL, "description" text NOT NULL DEFAULT '', "status" character varying(32) NOT NULL DEFAULT 'PENDING', "author_id" character varying(100) NOT NULL DEFAULT 'user-1', "is_completed" boolean NOT NULL DEFAULT false, "is_deleted" boolean NOT NULL DEFAULT false, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_8d12ff38fcc62aaba2cab748772" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "task_events" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "task_id" uuid NOT NULL, "event_name" character varying(100) NOT NULL, "payload" jsonb NOT NULL, "created_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_5ad150da47d65e2346ff40169cd" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_dda9e4deb97e6b0f7693c0f163" ON "task_events"  ("task_id") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_dda9e4deb97e6b0f7693c0f163"`,
    );
    await queryRunner.query(`DROP TABLE "task_events"`);
    await queryRunner.query(`DROP TABLE "tasks"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_733fafe6b0ec20ec7c93fdbbca"`,
    );
    await queryRunner.query(`DROP TABLE "outbox_events"`);
  }
}
