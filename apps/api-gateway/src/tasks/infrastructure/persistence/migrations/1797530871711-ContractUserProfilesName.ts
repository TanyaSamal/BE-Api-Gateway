import { MigrationInterface, QueryRunner } from 'typeorm';

export class ContractUserProfilesName1797530871711 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Удаляем триггер и функцию синхронизации
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_sync_user_name_fields ON user_profiles;`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS sync_user_name_fields();`);

    // 2. Удаляем устаревшую колонку full_name
    await queryRunner.query(`
      ALTER TABLE user_profiles
      DROP COLUMN IF EXISTS full_name;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Откат на случай необходимости вернуть колонку
    await queryRunner.query(`
      ALTER TABLE user_profiles
      ADD COLUMN IF NOT EXISTS full_name VARCHAR(255);
    `);

    await queryRunner.query(`
      UPDATE user_profiles
      SET full_name = NULLIF(trim(concat_ws(' ', first_name, last_name)), '')
      WHERE full_name IS NULL;
    `);
  }
}
