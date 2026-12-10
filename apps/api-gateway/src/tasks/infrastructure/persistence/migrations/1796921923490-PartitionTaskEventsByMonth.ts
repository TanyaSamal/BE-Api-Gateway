import { MigrationInterface, QueryRunner } from 'typeorm';

export class PartitionTaskEventsByMonth1796921923490 implements MigrationInterface {
  name = 'PartitionTaskEventsByMonth1796921923490';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Переименовываем существующую таблицу и её старый индекс
    await queryRunner.query(
      `ALTER TABLE "task_events" RENAME TO "task_events_old"`,
    );
    await queryRunner.query(
      `ALTER INDEX IF EXISTS "IDX_task_events_task_id" RENAME TO "IDX_task_events_old_task_id"`,
    );

    // 2. Создаём новую декларативно партиционированную таблицу по месяцам (RANGE по created_at)
    await queryRunner.query(`
      CREATE TABLE "task_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "task_id" uuid NOT NULL,
        "event_name" character varying(100) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamp without time zone NOT NULL DEFAULT now(),
        CONSTRAINT "PK_task_events_partitioned" PRIMARY KEY ("id", "created_at")
      ) PARTITION BY RANGE ("created_at");
    `);

    // 3. Создаём индекс по task_id (PostgreSQL 16 автоматически создаст локальные индексы на всех партициях)
    await queryRunner.query(`
      CREATE INDEX "IDX_task_events_task_id" ON "task_events" ("task_id");
    `);

    // 4. Создаём месячные партиции (актуальный период: конец 2026 - начало 2027)
    await queryRunner.query(`
      CREATE TABLE "task_events_y2026m11" PARTITION OF "task_events"
        FOR VALUES FROM ('2026-11-01 00:00:00') TO ('2026-12-01 00:00:00');
    `);
    await queryRunner.query(`
      CREATE TABLE "task_events_y2026m12" PARTITION OF "task_events"
        FOR VALUES FROM ('2026-12-01 00:00:00') TO ('2027-01-01 00:00:00');
    `);
    await queryRunner.query(`
      CREATE TABLE "task_events_y2027m01" PARTITION OF "task_events"
        FOR VALUES FROM ('2027-01-01 00:00:00') TO ('2027-02-01 00:00:00');
    `);
    await queryRunner.query(`
      CREATE TABLE "task_events_y2027m02" PARTITION OF "task_events"
        FOR VALUES FROM ('2027-02-01 00:00:00') TO ('2027-03-01 00:00:00');
    `);

    // Страховочная DEFAULT-партиция, чтобы события вне диапазона не вызывали ошибку вставки
    await queryRunner.query(`
      CREATE TABLE "task_events_default" PARTITION OF "task_events" DEFAULT;
    `);

    // 5. Переносим все исторические события из старой таблицы в партиционированную
    await queryRunner.query(`
      INSERT INTO "task_events" ("id", "task_id", "event_name", "payload", "created_at")
      SELECT "id", "task_id", "event_name", "payload", "created_at"
      FROM "task_events_old";
    `);

    // 6. Удаляем старую таблицу
    await queryRunner.query(`DROP TABLE "task_events_old"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Откат: возвращаем обычную непартиционированную таблицу
    await queryRunner.query(
      `ALTER TABLE "task_events" RENAME TO "task_events_partitioned_old"`,
    );

    await queryRunner.query(`
      CREATE TABLE "task_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "task_id" uuid NOT NULL,
        "event_name" character varying(100) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamp without time zone NOT NULL DEFAULT now(),
        CONSTRAINT "PK_task_events_id" PRIMARY KEY ("id")
      );
    `);

    await queryRunner.query(`
      INSERT INTO "task_events" ("id", "task_id", "event_name", "payload", "created_at")
      SELECT "id", "task_id", "event_name", "payload", "created_at"
      FROM "task_events_partitioned_old";
    `);

    await queryRunner.query(`DROP TABLE "task_events_partitioned_old"`);
    await queryRunner.query(`
      CREATE INDEX "IDX_task_events_task_id" ON "task_events" ("task_id");
    `);
  }
}
