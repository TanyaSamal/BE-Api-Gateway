import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpandUserProfilesName1797530834144 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Добавляем новые nullable-колонки (мгновенная операция в Postgres без блокировки таблицы)
    await queryRunner.query(`
      ALTER TABLE user_profiles
      ADD COLUMN IF NOT EXISTS first_name VARCHAR(100),
      ADD COLUMN IF NOT EXISTS last_name VARCHAR(100);
    `);

    // 2. Создаём триггерную функцию двусторонней синхронизации
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION sync_user_name_fields()
      RETURNS TRIGGER AS $$
      BEGIN
        -- Случай A: старый код записал/изменил full_name -> разбиваем на first_name и last_name
        IF (TG_OP = 'INSERT' AND NEW.full_name IS NOT NULL AND NEW.first_name IS NULL)
           OR (TG_OP = 'UPDATE' AND NEW.full_name IS DISTINCT FROM OLD.full_name) THEN
          NEW.first_name := NULLIF(split_part(trim(NEW.full_name), ' ', 1), '');
          NEW.last_name  := NULLIF(trim(substring(trim(NEW.full_name) FROM position(' ' IN trim(NEW.full_name) || ' ') + 1)), '');

        -- Случай B: новый код записал/изменил first_name или last_name -> собираем full_name
        ELSIF (TG_OP = 'INSERT' AND (NEW.first_name IS NOT NULL OR NEW.last_name IS NOT NULL))
              OR (TG_OP = 'UPDATE' AND (NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name)) THEN
          NEW.full_name := NULLIF(trim(concat_ws(' ', NEW.first_name, NEW.last_name)), '');
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    // 3. Вешаем триггер на таблицу user_profiles
    await queryRunner.query(`
      DROP TRIGGER IF EXISTS trg_sync_user_name_fields ON user_profiles;
      CREATE TRIGGER trg_sync_user_name_fields
      BEFORE INSERT OR UPDATE ON user_profiles
      FOR EACH ROW
      EXECUTE FUNCTION sync_user_name_fields();
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_sync_user_name_fields ON user_profiles;`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS sync_user_name_fields();`);
    await queryRunner.query(`
      ALTER TABLE user_profiles
      DROP COLUMN IF EXISTS first_name,
      DROP COLUMN IF EXISTS last_name;
    `);
  }
}
