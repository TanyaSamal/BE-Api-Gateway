import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUserTasksStatsMv1797438911008 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Создаём материализованное представление
    await queryRunner.query(`
      CREATE MATERIALIZED VIEW IF NOT EXISTS user_tasks_stats_mv AS
      SELECT
        author_id,
        COUNT(*) FILTER (WHERE is_completed = true) AS completed_count,
        COUNT(*) FILTER (
          WHERE is_completed = false
            AND (
              (metadata->>'dueDate' IS NOT NULL AND (metadata->>'dueDate')::timestamptz < NOW())
              OR (metadata->>'dueDate' IS NULL AND created_at < NOW() - INTERVAL '7 days')
            )
        ) AS overdue_count,
        COUNT(*) FILTER (
          WHERE is_completed = false
            AND NOT (
              (metadata->>'dueDate' IS NOT NULL AND (metadata->>'dueDate')::timestamptz < NOW())
              OR (metadata->>'dueDate' IS NULL AND created_at < NOW() - INTERVAL '7 days')
            )
        ) AS active_count,
        COUNT(*) AS total_count,
        NOW() AS refreshed_at
      FROM tasks
      WHERE is_deleted = false
      GROUP BY author_id
      WITH DATA;
    `);

    // 2. Уникальный индекс — обязательное условие для REFRESH ... CONCURRENTLY
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_user_tasks_stats_mv_author_id"
      ON user_tasks_stats_mv (author_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_user_tasks_stats_mv_author_id";`,
    );
    await queryRunner.query(
      `DROP MATERIALIZED VIEW IF EXISTS user_tasks_stats_mv;`,
    );
  }
}
