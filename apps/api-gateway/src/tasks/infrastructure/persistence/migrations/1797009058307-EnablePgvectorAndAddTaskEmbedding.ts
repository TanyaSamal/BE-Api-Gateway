import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnablePgvectorAndAddTaskEmbedding1797009058307 implements MigrationInterface {
  name = 'EnablePgvectorAndAddTaskEmbedding1797009058307';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS vector`);

    // 1536 — стандартная размерность для openai/text-embedding-3-small (через OpenRouter)
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "embedding" vector(1536)`,
    );

    // HNSW-индекс для ускорения поиска по косинусному расстоянию (<=>)
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tasks_embedding_hnsw"
      ON "tasks" USING hnsw ("embedding" vector_cosine_ops)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tasks_embedding_hnsw"`);
    await queryRunner.query(
      `ALTER TABLE "tasks" DROP COLUMN IF EXISTS "embedding"`,
    );
  }
}
