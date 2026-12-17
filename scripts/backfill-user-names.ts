import { DataSource } from 'typeorm';

const BATCH_SIZE = 1000;
const PAUSE_MS = 100; // Пауза между батчами, чтобы не нагружать I/O и WAL

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function backfillUserNames() {
  const dataSource = new DataSource({
    type: 'postgres',
    host: process.env.POSTGRES_HOST || 'localhost',
    port: Number(process.env.POSTGRES_PORT || 5432),
    username: process.env.POSTGRES_USER || 'postgres',
    password: process.env.POSTGRES_PASSWORD || 'postgres',
    database: process.env.POSTGRES_DB || 'task_platform',
  });

  await dataSource.initialize();
  console.log(
    '🚀 Старт батчевой миграции historical full_name -> first_name, last_name...',
  );

  let totalUpdated = 0;

  try {
    while (true) {
      // Выбираем пачку из 1000 ID с SKIP LOCKED, чтобы не мешать живым транзакциям
      const rawResult: Array<{ id: string }> = await dataSource.query(
        `
        WITH batch AS (
          SELECT id
          FROM user_profiles
          WHERE full_name IS NOT NULL
            AND first_name IS NULL
          LIMIT $1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE user_profiles u
        SET
          first_name = NULLIF(split_part(trim(u.full_name), ' ', 1), ''),
          last_name  = NULLIF(trim(substring(trim(u.full_name) FROM position(' ' IN trim(u.full_name) || ' ') + 1)), '')
        FROM batch
        WHERE u.id = batch.id
        RETURNING u.id;
        `,
        [BATCH_SIZE],
      );

      const rows = Array.isArray(rawResult[0]) ? rawResult[0] : rawResult;
      const updatedCount = rows.length;
      if (updatedCount === 0) {
        break;
      }

      totalUpdated += updatedCount;
      console.log(
        `✅ Обработан батч: ${updatedCount} строк (всего: ${totalUpdated})`,
      );

      await sleep(PAUSE_MS);
    }

    console.log(
      `🎉 Миграция завершена! Всего обновлено записей: ${totalUpdated}`,
    );
  } finally {
    await dataSource.destroy();
  }
}

backfillUserNames().catch((err) => {
  console.error('❌ Ошибка батчевой миграции:', err);
  process.exit(1);
});
