import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskMetadataGinIndex1796750025480 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
        ALTER TABLE "tasks"
        ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb
        `);

    await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "IDX_tasks_metadata_gin"
        ON "tasks" USING GIN ("metadata")
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_tasks_metadata_gin"
    `);

    await queryRunner.query(`
      ALTER TABLE "tasks"
      DROP COLUMN IF EXISTS "metadata"
    `);
  }
}
